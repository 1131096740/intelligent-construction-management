<template>
  <section ref="pageRef" class="home-page jg-responsive-workspace">
    <BusinessPageHeader title="工作台" />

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
      <section
        class="work-items-panel"
        :class="'jg-ledger-card'"
        aria-label="工作项台账"
      >
        <div class="jg-ledger-card__tabs">
          <nav class="work-items-tabs" :class="'jg-ledger-card__tab-list'" aria-label="工作项队列">
            <t-button
              v-for="queue in queues"
              :key="queue.id"
              variant="text"
              :aria-pressed="activeQueue === queue.id"
              @click="activeQueue = queue.id"
            >
              {{ queue.tabLabel }}
            </t-button>
          </nav>
          <div class="work-items-panel__meta">
            <h2 class="work-items-heading">工作项台账</h2>
            <span v-if="!loading" class="work-items-count">共 {{ visibleRows.length }} 项</span>
          </div>
        </div>

        <div id="work-items-panel" class="work-items-filter jg-ledger-card__toolbar" role="group" aria-label="工作项筛选">
          <t-select v-model="filters.project" aria-label="项目" :options="filterOptions.project" />
          <t-select v-model="filters.businessType" aria-label="业务类型" :options="filterOptions.businessType" />
          <div class="filter-search">
            <t-input
              v-model="filters.keyword"
              clearable
              aria-label="搜索工作项"
              placeholder="搜索工作项、单号或签约方"
            />
            <t-button
              variant="outline"
              aria-controls="home-extra-filters"
              :aria-expanded="showAllFilters"
              @click="showAllFilters = !showAllFilters"
            >
              {{ showAllFilters ? "收起筛选" : "更多筛选" }}
            </t-button>
            <t-button variant="text" @click="resetFilters">重置</t-button>
          </div>
          <div
            v-if="showAllFilters || filters.group || filters.status || filters.sort !== 'blocker'"
            id="home-extra-filters"
            class="extra-filters"
          >
            <label v-if="showAllFilters || filters.group" class="filter-field">
              <span class="jg-field-label">分组</span>
              <t-select v-model="filters.group" :options="filterOptions.group" />
            </label>
            <label v-if="showAllFilters || filters.status" class="filter-field">
              <span class="jg-field-label">状态</span>
              <t-select v-model="filters.status" :options="filterOptions.status" />
            </label>
            <label v-if="showAllFilters || filters.sort !== 'blocker'" class="filter-field">
              <span class="jg-field-label">排序</span>
              <t-select v-model="filters.sort" :options="sortOptions" />
            </label>
            <HomeActionGroups
              v-if="showAllFilters && actionGroups.length"
              class="home-action-groups"
              :groups="actionGroups"
              @open="go"
              @view-all="viewGroup"
            />
          </div>
        </div>

        <t-alert
          v-if="activeQueueModel?.truncated"
          class="work-items-panel__banner"
          theme="info"
          title="草稿较多"
          :message="queueTruncationMessage"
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
          class="work-items-panel__empty"
          title="当前条件下暂无工作项"
          :description="hasOpenItems ? '试试切换队列或调整筛选条件。' : ''"
        />

        <div
          v-else-if="isCompact"
          class="home-item-cards"
          :aria-busy="loading"
        >
          <article v-for="row in visibleRows" :key="row.id" class="home-item-card">
            <header>
              <h3>{{ row.title }}</h3>
              <t-tag size="small" variant="light" :theme="row.statusTone">{{ row.statusLabel }}</t-tag>
            </header>
            <div class="home-item-summary">
              <strong v-if="row.amountText" class="home-item-amount jg-money">{{ row.amountText }}</strong>
              <p class="home-item-meta">{{ row.businessCode }} · {{ row.businessTypeLabel }}</p>
            </div>
            <dl class="home-item-facts">
              <div><dt>项目</dt><dd>{{ row.projectName || "—" }}</dd></div>
              <div><dt>合同分类</dt><dd>{{ row.contractRelationshipLabel || "—" }}</dd></div>
              <div><dt>停留时间</dt><dd>{{ row.stayedText || "—" }}</dd></div>
            </dl>
            <footer>
              <div>
                <p class="card-current-label">当前办理</p>
                <span>{{ row.currentNode || "—" }}</span>
              </div>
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
                  :new-tab="true"
                  :to="row.targetPath"
                  appearance="mobile-primary"
                  :theme="row.canHandle === false ? 'default' : 'primary'"
                  :label="row.nextAction"
                />
              </div>
            </footer>
          </article>
        </div>

        <template v-else>
          <t-table
            class="jg-desktop-record-list jg-table-region jg-ledger-card__table"
            row-key="id"
            size="small"
            :columns="columns"
            :data="visibleRows"
            empty-cell-text="—"
            :loading="loading"
            table-layout="fixed"
            :max-height="visibleRows.length >= 60 ? 640 : undefined"
            :scroll="{ type: 'virtual', rowHeight: 54, bufferSize: 20, threshold: 60, isFixedRowHeight: false }"
          >
            <template #statusLabel="{ row }">
              <t-tag size="small" variant="light" :theme="row.statusTone">{{ row.statusLabel }}</t-tag>
            </template>
            <template #title="{ row }">
              <strong class="home-table-title">{{ row.title }}</strong>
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
            <template #contractRelationshipLabel="{ row }">{{ row.contractRelationshipLabel || "—" }}</template>
            <template #amountText="{ row }">
              <strong class="home-table-amount">{{ row.amountText || "—" }}</strong>
            </template>
            <template #currentNode="{ row }">{{ row.currentNode || "—" }}</template>
            <template #operation="{ row }">
              <div class="home-table-actions">
                <JgBusinessRecordLink
                  :new-tab="true"
                  :to="row.targetPath"
                  :label="row.nextAction"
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
          </t-table>
          <div v-if="visibleRows.length" class="jg-ledger-card__footer work-items-footer">
            <span>共 {{ visibleRows.length }} 条工作项</span>
          </div>
        </template>
      </section>

      <HomeProjectSection
        :projects="projects"
        :loading="projectsLoading"
        :error-message="projectsError"
        @open="openProject"
      />

      <div id="new-business">
        <BusinessLauncher />
      </div>
    </template>

    <t-dialog
      v-model:visible="deleteDraftDialogVisible"
      header="确认删除草稿？"
      :close-btn="!deletingDraft"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!deletingDraft"
      width="440px"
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
import type { PrimaryTableCol } from "tdesign-vue-next";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { useWorkItemsStore } from "../../stores/work-items.store";
import { useCompactContainer } from "../../composables/useCompactViewport";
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
import BusinessLauncher from "../../components/BusinessLauncher.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import {
  createReturnFocusRefreshController,
  openRouteInNewTab
} from "../../lib/new-tab-navigation";
import HomeActionGroups from "./HomeActionGroups.vue";
import HomeProjectSection from "./HomeProjectSection.vue";
import {
  emptyHomeWorkItemFilters,
  filterAndSortHomeWorkItemRows,
  hasOpenWorkItems,
  hasWorkItemPermissionData,
  homeWorkItemFilterOptions,
  homeWorkItemQuery,
  inferUserFormDraftFormKeyFromWorkItem,
  readHomeWorkItemQuery,
  resolveDeletableUserFormDraftId,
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

const columns: PrimaryTableCol<HomeWorkItemRow>[] = [
  { colKey: "statusLabel", title: "状态", width: 72 },
  { colKey: "title", title: "工作项" },
  { colKey: "businessCode", title: "业务编号", width: 120 },
  { colKey: "projectName", title: "项目", width: 140 },
  { colKey: "contractRelationshipLabel", title: "合同分类", width: 92 },
  { colKey: "businessTypeLabel", title: "业务类型", width: 94 },
  { colKey: "amountText", title: "金额/数量", width: 120, align: "right" },
  { colKey: "currentNode", title: "当前办理" },
  { colKey: "stayedText", title: "停留时间", width: 86 },
  { colKey: "operation", title: "操作", width: 136, align: "right" }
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
const queueTruncationMessage = computed(() => {
  const queue = activeQueueModel.value;
  if (!queue?.truncated) return "";
  const count = queue.total;
  return queue.id === "drafts"
    ? `共 ${count} 条。首页最多展示 30 条近期草稿和 30 条长期草稿，完整记录见对应台账。`
    : `共 ${count} 条，首页展示最近 ${queue.items.length} 条。完整记录见对应台账。`;
});
const allRows = computed(() => toHomeWorkItemRows(queues.value));
const filterOptions = computed(() => homeWorkItemFilterOptions(allRows.value));
const actionGroups = computed(() => toHomeActionGroups(workItems.value));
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
onBeforeUnmount(() => {
  window.clearTimeout(keywordQuerySyncTimer);
  returnFocusRefresh?.dispose();
  returnFocusRefresh = null;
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

function openProject(projectId: string) {
  openRouteInNewTab(router, { path: "/项目经营", query: { projectId } });
}

function go(path: string) {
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
  void loadSummary();
  void loadProjects();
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
});
</script>

<style scoped>
.home-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-lg-plus);
}
.home-page :deep(.business-page-header__actions:empty) { display: none; }
.work-items-panel__meta {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
}
.work-items-heading {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-secondary);
}
.work-items-count {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.work-items-filter, .extra-filters, .filter-search, .filter-field {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-sm);
}
.work-items-filter, .extra-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: end; }
.extra-filters, .filter-search, .home-action-groups { grid-column: 1 / -1; }
.filter-field { gap: 0; }
.filter-search { grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; }
.filter-field :deep(.t-input__wrap), .filter-field :deep(.t-select__wrap) { min-width: 0; }
.work-items-panel__banner { margin: var(--jg-space-md) var(--jg-space-lg) 0; }
.work-items-panel__empty { padding: var(--jg-space-xl) var(--jg-space-lg); }
.home-table-title { font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.home-table-code { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.home-table-amount { font-weight: var(--jg-font-weight-semibold); font-variant-numeric: tabular-nums; }
.home-item-cards { display: grid; gap: var(--jg-space-sm); padding: var(--jg-space-md); }

.home-item-card {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  overflow-wrap: anywhere;
}
.home-item-card header, .home-item-card footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--jg-space-sm);
}
.home-item-card h3 { margin: 0; font-size: var(--jg-font-size-body); color: var(--jg-color-text-primary); }
.home-item-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}
.home-item-amount {
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}
.home-item-meta { margin: 0; font-size: var(--jg-font-size-meta); color: var(--jg-color-text-tertiary); font-family: var(--jg-font-family-mono); }
.home-item-facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-xs) var(--jg-space-md);
  margin: var(--jg-space-xs) 0;
}
.home-item-facts dt { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-tertiary); }
.home-item-facts dd { margin: 0; font-variant-numeric: tabular-nums; }
.home-item-card footer { margin-top: auto; min-height: 52px; padding-top: var(--jg-space-xs); border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle); }
.home-item-card footer > div { min-width: 0; padding-block: var(--jg-space-xs); }
.card-current-label { margin: 0; font-size: var(--jg-font-size-meta); color: var(--jg-color-text-tertiary); }
.home-item-card footer :deep(.t-button) { min-height: 44px; }
.home-item-card footer :deep(.t-link) { min-height: 44px; }
.work-items-panel :deep(.t-tag--warning.t-tag--light) { background: var(--jg-color-bg-warning-soft); color: var(--jg-color-warning); }

.draft-aging-filter {
  display: flex;
  gap: var(--jg-space-sm);
  align-items: center;
  padding: var(--jg-space-sm) var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}
.work-items-panel :deep(.t-table th), .work-items-panel :deep(.t-table td) {
  padding: var(--jg-space-sm-plus) var(--jg-space-md);
  font-size: var(--jg-font-size-table-secondary);
  overflow-wrap: anywhere;
}
.work-items-panel :deep(.t-table td) { height: 54px; }
:deep(.t-button:focus-visible), :deep(.t-link:focus-visible),
:deep(.t-input:focus-within), :deep(.t-select:focus-within) {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: 2px;
}
@container jg-content (width < 680px) {
  .home-page { gap: var(--jg-space-md); }
  .home-item-cards { padding: var(--jg-space-sm-plus); }
  .home-item-card { padding: var(--jg-space-sm-plus) var(--jg-space-md); }
  .work-items-filter :deep(.t-input), .work-items-filter :deep(.t-button) { min-height: 44px; }
  .work-items-panel__meta { display: none; }
}
@container jg-content (width >= 680px) {
  .home-item-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .work-items-filter, .extra-filters { grid-template-columns: minmax(180px, 240px) minmax(180px, 240px) minmax(0, 1fr); }
  .filter-search { grid-column: auto; }
}
.work-items-footer { display: flex; }
.home-table-actions,
.home-item-card__actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-xs);
}
.home-draft-delete-body {
  display: grid;
  gap: var(--jg-space-sm);
}
.home-draft-delete-title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}
.home-draft-delete-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}
</style>
