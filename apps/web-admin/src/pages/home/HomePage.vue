<template>
  <section class="home-page">
    <BusinessPageHeader
      title="工作台"
    >
      <template #actions>
        <t-button
          theme="primary"
          @click="startNewBusiness"
        >
          新建业务
        </t-button>
        <t-button
          variant="outline"
          :loading="loading"
          @click="loadSummary"
        >
          刷新
        </t-button>
      </template>
    </BusinessPageHeader>

    <BusinessFeedback
      v-if="errorMessage"
      state="error"
      title="工作台读取失败"
      :description="errorMessage"
      action-label="重新加载"
      @action="loadSummary"
    />

    <BusinessFeedback
      v-if="loading && !workItems"
      state="loading"
      title="正在读取工作项"
      description="系统正在按当前账号的岗位与项目权限汇总事项，请稍候。"
    />

    <EmptyBusinessState
      v-else-if="!errorMessage && !hasPermissionData"
      title="暂无可见工作项"
      description="当前账号没有可汇总的项目业务权限，或暂未分配可见项目。"
    />

    <template v-else-if="workItems">
      <BusinessStatusSummary
        :items="summaryItems"
        appearance="metrics"
        class="home-metrics"
      />

      <HomeActionGroups
        v-if="actionGroups.length"
        :groups="actionGroups"
        @open="go"
        @view-all="viewGroup"
      />

      <EmptyBusinessState
        v-if="!hasOpenItems"
        title="当前没有待处理事项"
        description="工作项已处理完毕；后续新增事项会继续显示在此处。"
        :actions="[{ label: '进入审批中心', to: '/审批中心', primary: true }]"
      />

      <template v-else>
        <section
          class="work-items-panel"
          aria-label="工作项台账"
        >
          <t-tabs
            v-model="activeQueue"
            class="work-items-tabs"
          >
            <t-tab-panel
              v-for="queue in queues"
              :key="queue.id"
              :value="queue.id"
              :label="queue.tabLabel"
            />
          </t-tabs>

          <BusinessTableToolbar
            id="work-items-panel"
            title="工作项"
            appearance="plain"
          >
            <template #actions>
              <t-button
                size="small"
                variant="text"
                :aria-expanded="showAllFilters"
                @click="showAllFilters = !showAllFilters"
              >
                {{ showAllFilters ? "收起筛选" : "更多筛选" }}
              </t-button>
              <t-button
                size="small"
                variant="text"
                @click="resetFilters"
              >
                重置筛选
              </t-button>
            </template>

            <label class="filter-field">
              <span>项目</span>
              <t-select
                v-model="filters.project"
                :options="filterOptions.project"
                size="small"
              />
            </label>
            <label class="filter-field">
              <span>业务类型</span>
              <t-select
                v-model="filters.businessType"
                :options="filterOptions.businessType"
                size="small"
              />
            </label>
            <label class="filter-field filter-field--keyword">
              <span>关键词</span>
              <t-input
                v-model="filters.keyword"
                size="small"
                clearable
                placeholder="编号、项目、节点或下一步"
              />
            </label>
            <label
              v-if="showAllFilters || filters.group"
              class="filter-field"
            >
              <span>分组</span>
              <t-select
                v-model="filters.group"
                :options="filterOptions.group"
                size="small"
              />
            </label>
            <label
              v-if="showAllFilters || filters.status"
              class="filter-field"
            >
              <span>状态</span>
              <t-select
                v-model="filters.status"
                :options="filterOptions.status"
                size="small"
              />
            </label>
            <label
              v-if="showAllFilters || filters.sort !== 'blocker'"
              class="filter-field"
            >
              <span>排序</span>
              <t-select
                v-model="filters.sort"
                :options="sortOptions"
                size="small"
              />
            </label>
          </BusinessTableToolbar>

          <h2 class="work-items-heading">
            工作项台账
          </h2>
          <t-alert
            v-if="activeQueueModel?.truncated"
            theme="info"
            title="草稿较多"
            :message="activeQueue === 'drafts'
              ? `该队列共 ${activeQueueModel.total} 条，首页最多展示 30 条近期草稿和 30 条 90 天以上草稿；完整记录请进入对应业务台账。`
              : `该队列共 ${activeQueueModel.total} 条，首页展示最近 ${activeQueueModel.items.length} 条；完整记录请进入对应业务台账。`"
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

          <EmptyBusinessState
            v-if="!visibleRows.length && !loading"
            title="当前条件下暂无工作项"
            description="可以切换队列、调整筛选条件，或刷新工作台获取最新事项。"
          />

          <t-table
            v-else
            class="jg-desktop-record-list jg-table-region"
            row-key="id"
            size="small"
            :columns="columns"
            :data="visibleRows"
            :loading="loading"
            table-layout="fixed"
          >
            <template #statusLabel="{ row }">
              <t-tag
                size="small"
                :theme="row.statusTone"
                variant="light"
              >
                {{ row.statusLabel }}
              </t-tag>
            </template>
            <template #operation="{ row }">
              <t-link
                theme="primary"
                @click="go(row.targetPath)"
              >
                {{ row.nextAction }}
              </t-link>
            </template>
          </t-table>
          <div
            class="home-item-cards"
            :aria-busy="loading"
          >
            <BusinessRecordCard
              v-for="row in visibleRows"
              :key="row.id"
              :title="row.title"
              :context="[row.projectName, row.currentNode].filter(Boolean).join(' · ')"
            >
              <template #status>
                <t-tag
                  size="small"
                  :theme="row.statusTone"
                  variant="light"
                >
                  {{ row.statusLabel }}
                </t-tag>
              </template>
              <template #details>
                <dl>
                  <dt>单号</dt><dd>{{ row.businessCode }}</dd>
                  <dt>业务类型</dt><dd>{{ row.businessTypeLabel }}</dd>
                  <dt>合同分类</dt><dd>{{ row.contractRelationshipLabel ?? "非合同事项" }}</dd>
                  <dt>签约主体</dt><dd>{{ row.signingParty ?? "—" }}</dd>
                  <dt>停留时间</dt><dd>{{ row.stayedText }}</dd>
                </dl>
              </template>
              <template #actions>
                <strong v-if="row.amountText">{{ row.amountText }}</strong>
                <t-button
                  theme="primary"
                  variant="text"
                  @click="go(row.targetPath)"
                >
                  {{ row.nextAction }}
                </t-button>
              </template>
            </BusinessRecordCard>
          </div>
        </section>
      </template>

      <HomeProjectSection
        :projects="projects"
        :loading="projectsLoading"
        :error-message="projectsError"
        @open="openProject"
        @open-workbench="openProjectWorkbench"
      />

      <div id="new-business">
        <BusinessLauncher />
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import type { PrimaryTableCol } from "tdesign-vue-next";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchProjects,
  fetchWorkItems,
  type ProjectOptionReadModel,
  type WorkItemsReadModel
} from "../../api/core-flow-read.api";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import BusinessLauncher from "../../components/BusinessLauncher.vue";
import BusinessRecordCard from "../../components/BusinessRecordCard.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import BusinessTableToolbar from "../../components/BusinessTableToolbar.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import HomeActionGroups from "./HomeActionGroups.vue";
import HomeProjectSection from "./HomeProjectSection.vue";
import {
  emptyHomeWorkItemFilters,
  filterAndSortHomeWorkItemRows,
  hasOpenWorkItems,
  hasWorkItemPermissionData,
  homeWorkItemFilterOptions,
  homeWorkItemQuery,
  homeWorkItemSummaryItems,
  readHomeWorkItemQuery,
  toHomeActionGroups,
  toHomeWorkItemRows,
  toWorkItemQueues,
  type HomeWorkItemRow
} from "./home.config";

const router = useRouter();
const route = useRoute();
const initialState = readHomeWorkItemQuery(route.query as Record<string, unknown>);
const loading = ref(false);
const errorMessage = ref("");
const workItems = ref<WorkItemsReadModel | null>(null);
const activeQueue = ref(initialState.queue);
const showStaleDrafts = ref(initialState.showStaleDrafts);
const filters = reactive({ ...initialState.filters });
const showAllFilters = ref(false);
const projects = ref<ProjectOptionReadModel[]>([]);
const projectsLoading = ref(false);
const projectsError = ref("");

const columns: PrimaryTableCol<HomeWorkItemRow>[] = [
  { colKey: "statusLabel", title: "状态", width: 84 },
  { colKey: "title", title: "工作项", minWidth: 176, ellipsis: true },
  { colKey: "businessCode", title: "业务编号", width: 112, ellipsis: true },
  { colKey: "projectName", title: "项目", minWidth: 132, ellipsis: true },
  { colKey: "contractRelationshipLabel", title:"合同分类", minWidth:150 },
  { colKey: "signingParty", title:"原签约主体", minWidth:150 },
  { colKey: "businessTypeLabel", title: "业务类型", width: 104 },
  { colKey: "amountText", title: "金额/数量", width: 112, align: "right" },
  { colKey: "currentNode", title: "当前节点", minWidth: 128, ellipsis: true },
  { colKey: "stayedText", title: "停留时间", width: 104 },
  { colKey: "operation", title: "操作", width: 144, fixed: "right" }
];
const sortOptions = [
  { label: "阻塞优先", value: "blocker" },
  { label: "超时优先", value: "overdue" },
  { label: "金额风险优先", value: "amount" },
  { label: "停留时间优先", value: "stayed" }
];

const queues = computed(() => toWorkItemQueues(workItems.value));
const activeQueueModel = computed(() =>
  queues.value.find((queue) => queue.id === activeQueue.value) ?? null
);
const allRows = computed(() => toHomeWorkItemRows(queues.value));
const filterOptions = computed(() => homeWorkItemFilterOptions(allRows.value));
const actionGroups = computed(() => toHomeActionGroups(workItems.value));
const summaryItems = computed(() =>
  homeWorkItemSummaryItems(queues.value, workItems.value?.visibleProjectCount ?? 0)
);
const hasPermissionData = computed(() => hasWorkItemPermissionData(workItems.value));
const hasOpenItems = computed(() => hasOpenWorkItems(queues.value));
const visibleRows = computed(() =>
  filterAndSortHomeWorkItemRows(
    allRows.value.filter((row) =>
      row.queueId === activeQueue.value &&
      (row.queueId !== "drafts" || showStaleDrafts.value || row.agingStatus !== "stale")
    ),
    filters
  )
);

// 队列、筛选与分组写入 query：办理后浏览器后退回到首页仍保持原筛选（G7）。
watch(
  [activeQueue, () => ({ ...filters }), showStaleDrafts],
  () => {
    const query = homeWorkItemQuery({
      queue: activeQueue.value,
      filters: { ...filters },
      showStaleDrafts: showStaleDrafts.value
    });
    if (JSON.stringify(route.query) === JSON.stringify(query)) return;
    void router.replace({ path: route.path, query });
  }
);

async function loadSummary() {
  loading.value = true;
  errorMessage.value = "";
  try {
    workItems.value = await fetchWorkItems();
  } catch (error) {
    const reason = formatUnknownApiError(error, "工作项读取失败");
    errorMessage.value = `未能刷新工作项：${reason}。当前无法判断是否有新的待办；已加载内容不会被清空，请检查网络与账号权限后重试。`;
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
  filters.group = groupKey;
  document.getElementById("work-items-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function startNewBusiness() {
  document.getElementById("new-business")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function openProject(projectId: string) {
  void router.push({ path: "/项目经营", query: { projectId } });
}

function openProjectWorkbench() {
  void router.push("/项目经营");
}

function go(path: string) {
  void router.push(path);
}

onMounted(() => {
  void loadSummary();
  void loadProjects();
});
</script>

<style scoped>
.home-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  min-width: 0;
}

.home-metrics { border: none; }
.home-metrics :deep(.t-card__body) { gap: var(--jg-space-sm); }
.home-metrics.business-status-summary :deep(.business-status-summary__item) {
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  min-height: var(--jg-layout-header-height);
  padding: var(--jg-space-sm) var(--jg-space-md);
}

.home-metrics :deep(.business-status-summary__value) {
  font-size: var(--jg-font-size-section-title);
}

.filter-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.work-items-panel :deep(.business-table-toolbar__filters) {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.filter-field :deep(.t-select__wrap),
.filter-field :deep(.t-input__wrap) { min-width: 0; width: 100%; }

.filter-field > span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.work-items-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}

.work-items-heading {
  margin: var(--jg-space-sm) 0 0;
  font-size: var(--jg-font-size-section-title);
}

.home-item-cards { display: none; }

.draft-aging-filter {
  display: flex;
  gap: var(--jg-space-md);
  align-items: center;
  padding: var(--jg-space-sm) var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.work-items-tabs {
  min-width: 0;
}

.work-items-panel :deep(.t-table__content) {
  overflow-x: auto;
}

.work-items-panel :deep(.t-table th) {
  height: var(--jg-layout-table-row-height);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-table-secondary);
}

.work-items-panel :deep(.t-table td) {
  height: var(--jg-layout-table-row-height);
  font-size: var(--jg-font-size-table-secondary);
}

.work-items-panel :deep(.t-empty) {
  padding: var(--jg-space-xxl);
}

:deep(.t-button:focus-visible),
:deep(.t-link:focus-visible),
:deep(.t-input:focus-within),
:deep(.t-select:focus-within) {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: var(--jg-space-xs);
}

@container jg-content (max-width: 840px) {
  .work-items-panel .jg-desktop-record-list { display: none; }
  .home-item-cards { display: grid; gap: var(--jg-space-sm); }
}

@container jg-content (max-width: 620px) {
  .work-items-panel :deep(.business-table-toolbar__filters) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .filter-field--keyword { grid-column: 1 / -1; }
}
</style>
