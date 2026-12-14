<template>
  <section class="approval-center-page jg-responsive-ledger">
    <JgPageHeader title="审批中心" />

    <BusinessFeedback
      v-if="errorMessage"
      state="error"
      title="审批中心读取失败"
      :description="errorMessage"
      action-label="重新加载"
      @action="loadWorkItems"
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
      aria-label="审批中心台账"
      @update:active-tab="(value) => { activeView = value as ApprovalCenterTabKey; }"
    >
      <template
        v-if="activeView === 'pendingApproval' || (isWorkItemView && hasAnyFilter)"
        #tabs-extra
      >
        <div
          v-if="activeView === 'pendingApproval'"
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
            v-if="actionablePendingItems.length"
            theme="primary"
            size="medium"
            @click="startContinuousApproval"
          >
            开始连续审批（{{ actionablePendingItems.length }}）
          </t-button>
        </div>
        <span
          v-if="isWorkItemView && hasAnyFilter"
          class="filter-count"
        >已筛选 {{ filteredItems.length }} 项</span>
      </template>

      <template
        v-if="isWorkItemView"
        #toolbar
      >
        <JgFilterBar
          v-model:keyword="filters.keyword"
          v-model:expanded="filtersOpen"
          filter-mode="client-all"
          embedded
          keyword-placeholder="搜索事项、单号、项目或发起人"
          keyword-aria-label="搜索审批事项、单号、项目或发起人"
          :active-filter-count="activeAdvancedFilterCount"
          :active-chips="activeFilterChips"
          :has-active-filters="hasAnyFilter"
          :show-reset="true"
          @reset="resetFilters"
          @remove-chip="removeFilterChip"
        >
          <template #primary>
            <div class="approval-filter-select">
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
          </template>
          <template #advanced>
            <div class="approval-advanced-field">
              <span class="approval-advanced-field__label">发起人</span>
              <t-select
                v-model="filters.applicantName"
                :options="filterOptions.applicants.map(value => ({ label: value, value }))"
                size="medium"
                filterable
                clearable
                placeholder="全部发起人"
                aria-label="按发起人筛选"
              />
            </div>
            <div class="approval-advanced-field approval-advanced-field--checkbox">
              <t-checkbox v-model="filters.overdueOnly">
                只看逾期
              </t-checkbox>
            </div>
          </template>
        </JgFilterBar>
      </template>

      <template
        v-if="activeView === 'pendingApproval'"
        #banners
      >
        <div
          class="approval-quick-filter"
          role="group"
          aria-label="办理类型快速筛选"
        >
          <t-radio-group
            v-model="syncedApprovalActionGroup"
            variant="default-filled"
            size="small"
          >
            <t-radio-button
              v-for="option in approvalActionGroupFilterOptions"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}（{{ pendingActionGroupCounts[option.value] }}）
            </t-radio-button>
          </t-radio-group>
        </div>
      </template>

      <template v-if="isWorkItemView">
        <div
          v-if="loading && !workItems"
          class="message"
          role="status"
        >
          正在读取审批任务...
        </div>

        <div
          v-else-if="!filteredItems.length"
          class="empty-panel"
        >
          <h2>暂无审批任务</h2>
          <p>{{ activeTab.emptyText }}</p>
        </div>

        <div
          v-else
          class="approval-list"
        >
          <div
            class="approval-columns"
            aria-hidden="true"
          >
            <span>事项与项目</span>
            <span>发起人</span>
            <span>金额与当前办理</span>
            <span>操作</span>
          </div>
          <article
            v-for="item in pagedItems"
            :key="item.id"
            class="approval-item"
          >
            <div class="item-main">
              <div class="item-title-row">
                <h3>{{ item.title }}</h3>
                <t-tag
                  v-if="activeView === 'pendingApproval' && filters.actionGroup === 'all'"
                  size="small"
                  :theme="approvalActionGroupTag(item).theme"
                  variant="light-outline"
                >
                  {{ approvalActionGroupTag(item).label }}
                </t-tag>
              </div>
              <p class="item-meta">
                {{ approvalItemSummary(item).object }}
              </p>
            </div>
            <p class="item-applicant">
              {{ item.applicantName ? `${item.applicantName}发起` : "发起人未读取" }}
            </p>
            <div class="item-current">
              <div class="item-heading">
                <strong
                  v-if="item.amountText"
                  class="item-amount"
                >{{ item.amountText }}</strong>
                <t-tag
                  v-if="isRejectedWorkItem(item)"
                  size="small"
                  theme="danger"
                  variant="light"
                >
                  {{ approvalStatusLabel(item.businessStatus) }}
                </t-tag>
                <t-tag
                  v-if="item.overdue"
                  size="small"
                  theme="danger"
                  variant="light"
                >
                  {{ overdueBadgeText(item) }}
                </t-tag>
                <t-tag
                  v-if="parallelCompletionText(item)"
                  size="small"
                  theme="primary"
                  variant="light"
                >
                  {{ parallelCompletionText(item) }}
                </t-tag>
              </div>
              <p>{{ approvalStatusLabel(item.businessStatus) }} · {{ item.currentNode }}</p>
              <p
                v-if="isRejectedWorkItem(item) && item.nextAction"
                class="item-meta"
              >
                {{ item.nextAction }}
              </p>
            </div>
            <JgBusinessRecordLink
              class="item-action"
              :to="approvalItemTarget(item)"
              :new-tab="!(continuousApprovalMode && item.canHandle)"
              :theme="item.canHandle ? 'primary' : 'default'"
              size="small"
              :label="item.canHandle ? '去办理' : '查看详情'"
              @click="rememberApprovalQueue"
            />
          </article>
        </div>
      </template>

      <RelatedApprovalList
        v-else-if="activeView === 'participated'"
        key="participated"
        intro-text="你发起或参与的全部审批流程"
        empty-text="暂无与你相关的审批流程。"
      />

      <RelatedApprovalList
        v-else
        key="viewable"
        view="viewable"
        intro-text="你有查看权但未参与的审批流程"
        empty-text="当前没有你有查看权但未参与的审批流程。"
      />

      <template
        v-if="isWorkItemView && filteredItems.length"
        #footer
      >
        <div class="approval-pagination">
          <span>共 {{ filteredItems.length }} 条审批任务</span>
          <t-pagination
            v-model:current="currentPage"
            v-model:page-size="pageSize"
            size="small"
            :total="filteredItems.length"
            :page-size-options="APPROVAL_CENTER_PAGE_SIZE_OPTIONS"
            show-page-size
          />
        </div>
      </template>
    </JgLedgerCard>
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import RelatedApprovalList from "../../components/RelatedApprovalList.vue";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { useWorkItemsStore } from "../../stores/work-items.store";
import { createReturnFocusRefreshController } from "../../lib/new-tab-navigation";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import {
  appendApprovalQueueQuery,
  readContinuousApprovalPreference,
  saveApprovalQueueEntries,
  saveContinuousApprovalPreference
} from "../../lib/approval-queue";
import {
  fetchWorkItems,
  type WorkItemReadModel,
  type WorkItemsReadModel
} from "../../api/core-flow-read.api";
import {
  APPROVAL_CENTER_DEFAULT_PAGE_SIZE,
  APPROVAL_CENTER_PAGE_SIZE_OPTIONS,
  approvalActionGroupFilterOptions,
  approvalActionGroupTag,
  approvalCenterTabCount,
  approvalCenterTabs,
  approvalFilterOptions,
  countApprovalActionGroups,
  emptyApprovalCenterFilters,
  readApprovalCenterQuery,
  approvalItemSummary,
  approvalStatusLabel,
  filterApprovalItems,
  isRejectedWorkItem,
  overdueBadgeText,
  paginateApprovalItems,
  parallelCompletionText,
  type ApprovalActionGroupFilter,
  type ApprovalCenterFilters,
  type ApprovalCenterTabKey
} from "./approval-center-view";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const workItemsStore = useWorkItemsStore();
const continuousApprovalMode = ref(readContinuousApprovalPreference());
watch(continuousApprovalMode, (enabled) => {
  saveContinuousApprovalPreference(enabled);
});
const reviewId = computed(() => typeof route.query.review === "string" && route.query.review ? route.query.review : undefined);
const focusedReview = computed(() => Boolean(reviewId.value) && !reviewId.value?.startsWith("independent:"));
const loading = ref(false);
const errorMessage = ref("");
const initialQuery = readApprovalCenterQuery(route.query as Record<string, unknown>);
const activeView = ref<ApprovalCenterTabKey>(initialQuery.view);
const workItems = ref<WorkItemsReadModel | null>(null);
const filters = ref<ApprovalCenterFilters>({ ...initialQuery.filters });
const filtersOpen = ref(false);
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
const syncedApprovalActionGroup = computed<ApprovalActionGroupFilter>({
  get: () => filters.value.actionGroup,
  set: (value: ApprovalActionGroupFilter) => {
    filters.value = { ...filters.value, actionGroup: value };
  }
});
useUrlQuerySync({
  route,
  router,
  fields: {
    view: {
      type: "enum",
      state: activeView,
      allowed: approvalCenterTabs.map((tab) => tab.key),
      defaultValue: "pendingApproval",
      debounceMs: 0
    },
    keyword: { type: "string", state: syncedApprovalKeyword },
    status: { type: "string", state: syncedApprovalStatus, debounceMs: 0 },
    project: { type: "string", state: syncedApprovalProject, debounceMs: 0 },
    actionGroup: {
      type: "enum",
      state: syncedApprovalActionGroup,
      allowed: approvalActionGroupFilterOptions.map((option) => option.value),
      defaultValue: "all",
      debounceMs: 0
    }
  }
});

const isWorkItemView = computed(() => activeView.value === "pendingApproval" || activeView.value === "startedByMe");
const activeTab = computed(() => approvalCenterTabs.find(tab => tab.key === activeView.value) ?? approvalCenterTabs[0]);
const sourceItems = computed<WorkItemReadModel[]>(() => {
  const center = workItems.value?.approvalCenter;
  if (!center) return [];
  return activeView.value === "pendingApproval" ? center.pendingApproval : center.startedByMe;
});
const pendingActionGroupCounts = computed(() =>
  countApprovalActionGroups(workItems.value?.approvalCenter?.pendingApproval ?? [])
);
const effectiveFilters = computed<ApprovalCenterFilters>(() => ({
  ...filters.value,
  actionGroup: activeView.value === "pendingApproval" ? filters.value.actionGroup : "all"
}));
const filteredItems = computed(() =>
  isWorkItemView.value ? filterApprovalItems(sourceItems.value, effectiveFilters.value) : []
);
const currentPage = ref(1);
const pageSize = ref(APPROVAL_CENTER_DEFAULT_PAGE_SIZE);
const paginationState = computed(() =>
  paginateApprovalItems(filteredItems.value, currentPage.value, pageSize.value)
);
const pagedItems = computed(() => paginationState.value.items);
watch(
  [activeView, effectiveFilters, pageSize],
  () => {
    currentPage.value = 1;
  }
);
watch(
  () => paginationState.value.page,
  (safePage) => {
    if (currentPage.value !== safePage) {
      currentPage.value = safePage;
    }
  }
);
const actionablePendingItems = computed(() =>
  activeView.value === "pendingApproval"
    ? filteredItems.value.filter((item) => item.canHandle && Boolean(item.targetPath))
    : []
);

function rememberApprovalQueue() {
  if (!actionablePendingItems.value.length) return;
  saveApprovalQueueEntries(
    actionablePendingItems.value.map((item) => ({
      id: item.id,
      title: item.title,
      targetPath: item.targetPath,
      amountText: item.amountText
    })),
    auth.user?.id
  );
}

function approvalItemTarget(item: WorkItemReadModel) {
  if (continuousApprovalMode.value && item.canHandle && item.targetPath) {
    return appendApprovalQueueQuery(item.targetPath);
  }
  return item.targetPath;
}

function startContinuousApproval() {
  const first = actionablePendingItems.value[0];
  if (!first) return;
  continuousApprovalMode.value = true;
  rememberApprovalQueue();
  void router.push(appendApprovalQueueQuery(first.targetPath));
}
const filterOptions = computed(() => approvalFilterOptions(sourceItems.value));
const approvalLedgerTabs = computed<JgLedgerCardTab[]>(() =>
  approvalCenterTabs.map((tab) => ({
    value: tab.key,
    label: tab.label,
    count: approvalCenterTabCount(workItems.value, tab.key)
  }))
);
const activeAdvancedFilterCount = computed(() =>
  [filters.value.applicantName, filters.value.overdueOnly].filter(Boolean).length
);
const activeFilterCount = computed(() => [
  filters.value.projectName,
  filters.value.status,
  filters.value.applicantName,
  filters.value.overdueOnly,
  activeView.value === "pendingApproval" && filters.value.actionGroup !== "all"
].filter(Boolean).length);
const hasAnyFilter = computed(() => Boolean(filters.value.keyword.trim() || activeFilterCount.value));
const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (activeView.value === "pendingApproval" && filters.value.actionGroup !== "all") {
    const label = approvalActionGroupFilterOptions.find((item) => item.value === filters.value.actionGroup)?.label ?? filters.value.actionGroup;
    chips.push({ key: "actionGroup", label: "类型", valueLabel: label });
  }
  if (filters.value.keyword.trim()) {
    chips.push({ key: "keyword", label: "关键词", valueLabel: filters.value.keyword.trim() });
  }
  if (filters.value.projectName) {
    chips.push({ key: "projectName", label: "项目", valueLabel: filters.value.projectName });
  }
  if (filters.value.status) {
    const label = filterOptions.value.statuses.find((item) => item.value === filters.value.status)?.label ?? filters.value.status;
    chips.push({ key: "status", label: "状态", valueLabel: label });
  }
  if (filters.value.applicantName) {
    chips.push({ key: "applicantName", label: "发起人", valueLabel: filters.value.applicantName });
  }
  if (filters.value.overdueOnly) {
    chips.push({ key: "overdueOnly", label: "时效", valueLabel: "只看逾期" });
  }
  return chips;
});

function removeFilterChip(key: string) {
  if (key === "actionGroup") filters.value = { ...filters.value, actionGroup: "all" };
  else if (key === "keyword") filters.value = { ...filters.value, keyword: "" };
  else if (key === "projectName") filters.value = { ...filters.value, projectName: "" };
  else if (key === "status") filters.value = { ...filters.value, status: "" };
  else if (key === "applicantName") filters.value = { ...filters.value, applicantName: "" };
  else if (key === "overdueOnly") filters.value = { ...filters.value, overdueOnly: false };
}

function resetFilters() {
  filters.value = { ...emptyApprovalCenterFilters };
}

async function loadWorkItems(force?: unknown) {
  loading.value = true;
  errorMessage.value = "";
  try {
    workItems.value = await workItemsStore.load(auth.user?.id ?? "", fetchWorkItems, {
      force: Boolean(force)
    });
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "读取审批中心失败");
  } finally {
    loading.value = false;
  }
}

let returnFocusRefresh: ReturnType<typeof createReturnFocusRefreshController> | null = null;

watch(focusedReview, focused => {
  if (!focused && !workItems.value) void loadWorkItems();
}, { immediate: true });

onMounted(() => {
  returnFocusRefresh = createReturnFocusRefreshController(
    () => {
      void loadWorkItems(true);
    },
    {
      shouldRefresh: () => !focusedReview.value && !loading.value
    }
  );
});

onBeforeUnmount(() => {
  returnFocusRefresh?.dispose();
  returnFocusRefresh = null;
});
</script>

<style scoped>
.approval-center-page {
  display: grid;
  gap: var(--jg-space-md);
}

.approval-filter-select {
  flex: 0 1 176px;
  min-width: 148px;
}

.approval-advanced-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 168px;
}

.approval-advanced-field--checkbox {
  align-self: center;
  min-width: auto;
  padding-top: var(--jg-space-md);
}

.approval-advanced-field__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

h2,
h3,
p { margin: 0; }
h2 { font-size: var(--jg-font-size-section-title); }
h3 { font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
  overflow: hidden;
  white-space: nowrap;
}
.approval-workbench-card__tabs {
  padding-block: 0;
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
.tab-bar { flex: 1; min-width: 0; }
.tab-bar :deep(.t-tabs__nav-container::after) { display: none; }
.tab-bar :deep(.t-tabs__bar) {
  height: 2px;
  background: var(--jg-color-brand);
}
.tab-bar :deep(.t-tabs__nav-wrap) { gap: var(--jg-space-xs); }
.tab-bar :deep(.t-tabs__nav-item) {
  min-height: 44px;
  padding: 0 var(--jg-space-md);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}
.tab-bar :deep(.t-tabs__nav-item.t-is-active) {
  background: transparent;
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
}
.tab-bar :deep(.t-tabs__content) { display: none; }

.filter-bar,
.filter-search,
.filter-fields {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
}
.filter-bar {
  grid-template-columns: minmax(var(--jg-layout-list-filter-keyword-min-width), 1.6fr) minmax(0, 3fr);
  align-items: center;
}
.filter-fields {
  grid-template-columns: repeat(3, minmax(0, 1fr)) auto auto;
  align-items: center;
}
.filter-label {
  position: absolute;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
  overflow: hidden;
  white-space: nowrap;
}
.filter-toggle { display: none; }
.filter-bar :deep(.t-input--default) { border-color: var(--jg-color-border); }
.list-heading { display: flex; align-items: baseline; gap: var(--jg-space-sm); flex-shrink: 0; }
.filter-count,
.approval-item p { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); }
.item-meta { color: var(--jg-color-text-tertiary); }

.message,
.empty-panel {
  padding: var(--jg-space-xl) var(--jg-space-lg);
  text-align: center;
  color: var(--jg-color-text-tertiary);
}
.empty-panel { display: grid; gap: var(--jg-space-xs); justify-items: center; }
.empty-panel h2 { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-medium); }
.empty-panel p { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }

.approval-list { display: grid; gap: var(--jg-space-sm); padding: var(--jg-space-md); }
.approval-columns { display: none; }
.approval-item {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr) 7rem;
  grid-template-areas: "main current action" "applicant current action";
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}
.item-main,
.item-current { display: grid; gap: 4px; min-width: 0; overflow-wrap: anywhere; }
.item-main { grid-area: main; }
.item-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}
.approval-quick-filter {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}
.approval-pagination {
  display: flex;
  width: 100%;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
.item-payment-matter { max-inline-size: var(--jg-layout-readable-line); color: var(--jg-color-text-secondary); }
.item-applicant { grid-area: applicant; overflow-wrap: anywhere; color: var(--jg-color-text-primary); }
.item-current { grid-area: current; }
.item-heading { display: flex; flex-wrap: wrap; gap: var(--jg-space-xs) var(--jg-space-sm); align-items: center; }
.item-amount { font-variant-numeric: tabular-nums; font-size: var(--jg-font-size-body); color: var(--jg-color-text-primary); }
.item-action {
  grid-area: action;
  justify-self: end;
  font-weight: var(--jg-font-weight-medium);
}
.item-action:focus-visible {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: var(--jg-space-xs);
}
.badge { padding: 1px var(--jg-space-sm); font-size: var(--jg-font-size-meta); border-radius: var(--jg-radius-control); }
.badge.overdue { color: var(--jg-color-warning); background: var(--jg-color-bg-warning-soft); }
.badge.parallel { color: var(--jg-color-brand); background: var(--jg-color-bg-brand-soft); }

@container jg-page (width >= 1080px) {
  .approval-list {
    gap: 0;
    padding: 0;
  }
  .approval-columns,
  .approval-item {
    display: grid;
    grid-template-columns: minmax(0, 2fr) minmax(0, 0.8fr) minmax(0, 1.6fr) 8.5rem;
    align-items: center;
    padding: var(--jg-space-sm) var(--jg-space-md);
    column-gap: var(--jg-space-lg);
  }
  .approval-columns {
    min-height: 40px;
    background: var(--jg-color-bg-muted);
    color: var(--jg-color-text-secondary);
    font-size: var(--jg-font-size-meta);
    font-weight: var(--jg-font-weight-semibold);
  }
  .approval-columns > :last-child { text-align: right; }
  .approval-item {
    min-height: 60px;
    grid-template-areas: "main applicant current action";
    border: 0;
    border-top: var(--jg-border-width-base) solid var(--jg-color-border);
    border-radius: 0;
  }
  .approval-item:hover { background: var(--jg-color-bg-muted); }
}

@container jg-page (max-width: 900px) {
  .filter-bar { grid-template-columns: minmax(0, 1fr); }
  .filter-search { grid-template-columns: minmax(0, 1fr) auto; }
  .filter-toggle { display: inline-flex; }
  .filter-fields { display: none; }
  .filter-fields.is-expanded { display: grid; padding-block: var(--jg-space-xs); }
}

@container jg-page (max-width: 620px) {
  .approval-workbench-card__tabs { padding-inline: var(--jg-space-sm); }
  .list-heading { display: none; }
  .tab-bar :deep(.t-tabs__nav-wrap) { justify-content: space-between; width: 100%; }
  .tab-bar :deep(.t-tabs__nav-item) {
    flex: 1;
    justify-content: center;
    padding-inline: var(--jg-space-xs);
    font-size: var(--jg-font-size-meta);
  }
  .approval-list { padding: var(--jg-space-sm); }
  .filter-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .filter-search :deep(.t-input),
  .filter-toggle,
  .item-action,
  .continuous-approval-toggle,
  .continuous-approval-controls :deep(.t-button) { min-height: 44px; }
  .approval-item {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: "main main" "applicant applicant" "current action";
    row-gap: var(--jg-space-xs);
  }
  .item-payment-matter {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
  }
  .item-action {
    align-self: end;
    padding-inline: var(--jg-space-sm);
    border-radius: var(--jg-radius-control);
  }
  .item-action.t-link--theme-primary { background: var(--jg-color-bg-brand-soft); }
}
</style>
