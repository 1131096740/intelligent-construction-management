<template>
  <section class="approval-center-page jg-responsive-ledger">
    <BusinessPageHeader title="审批中心">
      <template #actions>
        <t-button
          variant="outline"
          :loading="loading"
          @click="loadWorkItems"
        >
          刷新
        </t-button>
      </template>
    </BusinessPageHeader>

    <div
      v-if="errorMessage"
      class="message error"
      role="alert"
    >
      {{ errorMessage }}
    </div>

    <ApprovalProgressPanel
      v-if="independentReviewId"
      :instance-id="independentReviewId"
    />

    <t-tabs
      v-model="activeView"
      class="tab-bar"
    >
      <t-tab-panel
        v-for="tab in approvalCenterTabs"
        :key="tab.key"
        :value="tab.key"
        :label="tabLabel(tab)"
      />
    </t-tabs>

    <template v-if="isWorkItemView">
      <div class="filter-bar">
        <label>
          <span>搜索审批</span>
          <t-input
            v-model="filters.keyword"
            clearable
            placeholder="事项、单号、项目或发起人"
            aria-label="搜索审批"
          />
        </label>
        <label>
          <span>项目</span>
          <t-select
            v-model="filters.projectName"
            :options="filterOptions.projects.map(value => ({ label: value, value }))"
            clearable
            placeholder="全部项目"
            aria-label="按项目筛选"
          />
        </label>
        <label>
          <span>状态</span>
          <t-select
            v-model="filters.status"
            :options="filterOptions.statuses"
            clearable
            placeholder="全部状态"
            aria-label="按状态筛选"
          />
        </label>
        <label>
          <span>发起人</span>
          <t-select
            v-model="filters.applicantName"
            :options="filterOptions.applicants.map(value => ({ label: value, value }))"
            clearable
            placeholder="全部发起人"
            aria-label="按发起人筛选"
          />
        </label>
        <label class="overdue-filter">
          <t-switch
            v-model="filters.overdueOnly"
            aria-label="只看逾期"
          />
          <span>只看逾期</span>
        </label>
      </div>

      <div class="list-heading">
        <h2>审批事项</h2>
        <span class="filter-count">共 {{ filteredItems.length }} 项</span>
      </div>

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
        <article
          v-for="item in filteredItems"
          :key="item.id"
          class="approval-item"
        >
          <div class="item-main">
            <div class="item-heading">
              <h3 class="item-title">
                {{ approvalItemSummary(item).title }}
              </h3>
              <span
                v-if="item.overdue"
                class="badge overdue"
              >逾期</span>
              <span
                v-if="parallelCompletionText(item)"
                class="badge parallel"
              >{{ parallelCompletionText(item) }}</span>
            </div>
            <p>{{ approvalItemSummary(item).object }}</p>
            <p>{{ item.applicantName || "发起人未读取" }}发起 · {{ approvalStatusLabel(item.businessStatus) }} · {{ item.currentNode }}</p>
          </div>
          <div class="item-side">
            <strong class="item-amount">{{ approvalItemSummary(item).amount }}</strong>
            <div class="item-actions">
              <t-button
                variant="outline"
                :aria-expanded="expandedId === item.id"
                @click="toggleDetail(item)"
              >
                {{ expandedId === item.id ? "收起进度" : "查看进度与审批单" }}
              </t-button>
              <t-button
                variant="outline"
                @click="goDetail(item)"
              >
                打开原单及附件
              </t-button>
              <t-button
                v-if="item.canHandle"
                theme="primary"
                variant="text"
                @click="goDetail(item)"
              >
                去办理
              </t-button>
            </div>
          </div>
          <ApprovalProgressPanel
            v-if="expandedId === item.id"
            class="item-progress"
            :instance-id="approvalItemInstanceId(item) ?? undefined"
            :business-type="approvalItemInstanceId(item) ? undefined : item.businessType"
            :business-id="approvalItemInstanceId(item) ? undefined : item.businessId"
            :refresh-key="item.id"
          />
        </article>
      </div>
    </template>

    <RelatedApprovalList
      v-else-if="activeView === 'participated'"
      intro-text="查看你发起或参与的全部审批，包括已处理、后续节点和已结束流程。"
      empty-text="暂无与你相关的审批流程。"
    />

    <RelatedApprovalList
      v-else
      view="viewable"
      intro-text="这里只列出你有查看权但未参与的流程；可查看、可催办，但不显示办理按钮。"
      empty-text="当前没有你有查看权但未参与的审批流程。"
    />
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import RelatedApprovalList from "../../components/RelatedApprovalList.vue";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  fetchWorkItems,
  type WorkItemReadModel,
  type WorkItemsReadModel
} from "../../api/core-flow-read.api";
import { navigateToApprovalWorkItem } from "./approval-center-navigation";
import {
  approvalCenterTabs,
  approvalFilterOptions,
  readApprovalCenterQuery,
  approvalItemInstanceId,
  approvalItemSummary,
  approvalStatusLabel,
  filterApprovalItems,
  parallelCompletionText,
  type ApprovalCenterFilters,
  type ApprovalCenterTabKey
} from "./approval-center-view";

const router = useRouter();
const route = useRoute();
const independentReviewId = computed(() => typeof route.query.review === "string" && route.query.review.startsWith("independent:")
  ? route.query.review : undefined);
const loading = ref(false);
const errorMessage = ref("");
const initialQuery = readApprovalCenterQuery(route.query as Record<string, unknown>);
const activeView = ref<ApprovalCenterTabKey>(initialQuery.view);
const workItems = ref<WorkItemsReadModel | null>(null);
const filters = ref<ApprovalCenterFilters>({ ...initialQuery.filters });
const expandedId = ref("");

const isWorkItemView = computed(() => activeView.value === "pendingApproval" || activeView.value === "startedByMe");
const activeTab = computed(() => approvalCenterTabs.find(tab => tab.key === activeView.value) ?? approvalCenterTabs[0]);
const sourceItems = computed<WorkItemReadModel[]>(() => {
  const center = workItems.value?.approvalCenter;
  if (!center) return [];
  return activeView.value === "pendingApproval" ? center.pendingApproval : center.startedByMe;
});
const filteredItems = computed(() => isWorkItemView.value ? filterApprovalItems(sourceItems.value, filters.value) : []);
const filterOptions = computed(() => approvalFilterOptions(sourceItems.value));

function tabLabel(tab: typeof approvalCenterTabs[number]) {
  if (tab.key !== "pendingApproval" && tab.key !== "startedByMe") return tab.label;
  const count = workItems.value?.approvalCenter?.[tab.key]?.length ?? 0;
  return `${tab.label} ${count}`;
}

async function loadWorkItems() {
  loading.value = true;
  errorMessage.value = "";
  try {
    workItems.value = await fetchWorkItems();
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "读取审批中心失败");
  } finally {
    loading.value = false;
  }
}

function toggleDetail(item: WorkItemReadModel) {
  expandedId.value = expandedId.value === item.id ? "" : item.id;
}

function goDetail(item: WorkItemReadModel) {
  void navigateToApprovalWorkItem(router, item);
}

onMounted(() => {
  void loadWorkItems();
});
</script>

<style scoped>
.approval-center-page { display: grid; gap: var(--jg-space-md); min-width: 0; }

h2,
h3,
p { margin: 0; }
h2 { font-size: var(--jg-font-size-section-title); }
h3 { font-size: var(--jg-font-size-body); }
.tab-bar :deep(.t-tabs__nav-item) { padding-inline: var(--jg-space-md); }

.filter-bar {
  display: grid;
  grid-template-columns: minmax(0, 2fr) repeat(3, minmax(0, 1fr)) auto;
  align-items: end;
  gap: var(--jg-space-md);
}

.filter-bar label { display: grid; min-width: 0; gap: var(--jg-space-xs); }
.filter-bar label > span,
.filter-count,
.approval-item p { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); }

.filter-bar .overdue-filter {
  min-height: var(--jg-layout-control-min-height);
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
}
.list-heading { display: flex; align-items: baseline; gap: var(--jg-space-sm); }

.message,
.empty-panel,
.approval-item {
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}
.message.error { color: var(--jg-color-danger); background: var(--jg-color-bg-danger-soft); }
.empty-panel { display: grid; gap: var(--jg-space-xs); }
.empty-panel p { color: var(--jg-color-text-secondary); }

.approval-list { display: grid; gap: var(--jg-space-sm); }
.approval-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, auto);
  gap: var(--jg-space-md);
}

.item-main { display: grid; gap: var(--jg-space-xs); min-width: 0; overflow-wrap: anywhere; }
.item-heading { display: flex; flex-wrap: wrap; gap: var(--jg-space-sm); align-items: center; }
.item-side { display: grid; gap: var(--jg-space-sm); align-content: start; justify-items: end; min-width: 0; }
.item-actions { display: flex; flex-wrap: wrap; gap: var(--jg-space-xs); justify-content: flex-end; }
.item-amount { font-variant-numeric: tabular-nums; }
.item-progress { grid-column: 1 / -1; }
.badge { padding: 0 var(--jg-space-sm); font-size: var(--jg-font-size-meta); border-radius: var(--jg-radius-control); }
.badge.overdue { color: var(--jg-color-danger); background: var(--jg-color-bg-danger-soft); }
.badge.parallel { color: var(--jg-color-brand); background: var(--jg-color-bg-brand-soft); }

@container jg-page (max-width: 840px) {
  .filter-bar { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .approval-item { grid-template-columns: minmax(0, 1fr); }
  .item-side { justify-items: start; }
  .item-actions { justify-content: flex-start; }
}

@container jg-page (max-width: 620px) {
  .filter-bar { grid-template-columns: minmax(0, 1fr); }
  .tab-bar :deep(.t-tabs__nav-item) { padding-inline: var(--jg-space-sm); }
}
</style>
