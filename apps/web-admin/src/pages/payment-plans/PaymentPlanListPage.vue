<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  PAYMENT_PLAN_PERIOD_TYPE_LABELS,
  PAYMENT_PLAN_PERIOD_TYPES,
  PAYMENT_PLAN_STATUS_LABELS,
  isPaymentPlanEditableStatus,
  type PaymentPlanCreateCapabilityResponse,
  type PaymentPlanPeriodType,
  type PaymentPlanStatus
} from "@jiangkong/shared-domain";
import { fetchProjects, type ProjectOptionReadModel } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchPaymentPlanCreateCapability,
  fetchPaymentPlans,
  type PaymentPlanListItemWithHandlers
} from "../../api/payment-plan.api";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import BusinessMobileCards, { type BusinessMobileCard } from "../../components/BusinessMobileCards.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import {
  appendUpcomingTurnMobileText,
  hasUpcomingApprovalTurn
} from "../../components/jg-pending-handler.helpers";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { formatBeijingDateTime } from "../../lib/date-display";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import { LEDGER_PENDING_HANDLER_COLUMN_TITLE } from "../../lib/ledger-plain-text";
import {
  PAYMENT_PLAN_LIST_COLUMNS,
  formatPlanMoney,
  paymentPlanPeriodLabel,
  paymentPlanStatusLabel,
  paymentPlanStatusTone
} from "./payment-plan.helpers";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const isCompact = useCompactViewport();

const loading = ref(false);
const loadingMore = ref(false);
const loadError = ref("");
const items = ref<PaymentPlanListItemWithHandlers[]>([]);
const totalCount = ref(0);
const nextCursor = ref<string | null>(null);
const projects = ref<ProjectOptionReadModel[]>([]);
const createCapability = ref<PaymentPlanCreateCapabilityResponse | null>(null);

const activeStatus = ref<"all" | PaymentPlanStatus>("all");
const selectedProjectId = ref("");
const legacyProjectQuery = ref("");
const selectedPeriodType = ref<"" | PaymentPlanPeriodType>("");
const mineOnly = ref(false);
const keyword = ref("");
let loadSeq = 0;
let syncingExternalQuery = false;

const allowedStatusValues = [
  "all",
  "draft",
  "in_approval",
  "approved",
  "rejected",
  "withdrawn",
  "voided"
] as const;

const allowedPeriodTypeValues = ["", ...PAYMENT_PLAN_PERIOD_TYPES] as const;

const urlQuerySync = useUrlQuerySync({
  route,
  router,
  fields: {
    projectId: { type: "string", state: selectedProjectId, debounceMs: 0 },
    project: { type: "string", state: legacyProjectQuery, debounceMs: 0 },
    status: {
      type: "enum",
      state: activeStatus,
      allowed: allowedStatusValues,
      defaultValue: "all",
      debounceMs: 0
    },
    periodType: {
      type: "enum",
      state: selectedPeriodType,
      allowed: allowedPeriodTypeValues,
      defaultValue: "",
      debounceMs: 0
    },
    q: { type: "string", state: keyword }
  },
  onExternalSync: () => {
    syncingExternalQuery = true;
    normalizeLegacyProjectQuery();
    void Promise.all([loadCreateCapability(), loadPlans(false)]);
    queueMicrotask(() => {
      syncingExternalQuery = false;
    });
  }
});

function normalizeLegacyProjectQuery() {
  if (!legacyProjectQuery.value) return;
  if (!selectedProjectId.value) {
    selectedProjectId.value = legacyProjectQuery.value;
  }
  legacyProjectQuery.value = "";
  urlQuerySync.flush();
}

normalizeLegacyProjectQuery();

const statusTabs = [
  { value: "all", label: "全部" },
  { value: "draft", label: PAYMENT_PLAN_STATUS_LABELS.draft },
  { value: "in_approval", label: PAYMENT_PLAN_STATUS_LABELS.in_approval },
  { value: "approved", label: PAYMENT_PLAN_STATUS_LABELS.approved },
  { value: "rejected", label: PAYMENT_PLAN_STATUS_LABELS.rejected },
  { value: "withdrawn", label: PAYMENT_PLAN_STATUS_LABELS.withdrawn },
  { value: "voided", label: PAYMENT_PLAN_STATUS_LABELS.voided }
];

const periodTypeOptions = [
  { label: "全部周期", value: "" },
  ...PAYMENT_PLAN_PERIOD_TYPES.map((value) => ({
    value,
    label: PAYMENT_PLAN_PERIOD_TYPE_LABELS[value]
  }))
];

const projectOptions = computed(() => [
  { label: "全部可见项目", value: "" },
  ...projects.value.map((project) => ({
    value: project.id,
    label: `${project.code} · ${project.name}`
  }))
]);

const tablePrefs = useTablePreferences<PaymentPlanListItemWithHandlers>({
  pageId: "project-fund-plan-ledger",
  schemaVersion: 1,
  userId: () => auth.user?.id,
  columns: PAYMENT_PLAN_LIST_COLUMNS,
  newlyAddedDefaultKeys: ["currentHandler"],
  defaultSort: { key: "updatedAt", direction: "desc" }
});

const canCreate = computed(() => Boolean(createCapability.value?.canCreate));
const createBlockedReason = computed(
  () => createCapability.value?.blockedReason?.trim() || "当前账号无权新建项目资金计划"
);

const ledgerCountText = computed(() => `共 ${totalCount.value} 份资金计划`);

const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (selectedProjectId.value) {
    const label =
      projectOptions.value.find((opt) => opt.value === selectedProjectId.value)?.label ??
      "已选项目";
    chips.push({ key: "projectId", label: "项目", valueLabel: label });
  }
  if (selectedPeriodType.value) {
    chips.push({
      key: "periodType",
      label: "周期",
      valueLabel: paymentPlanPeriodLabel(selectedPeriodType.value)
    });
  }
  if (mineOnly.value) {
    chips.push({ key: "mineOnly", label: "范围", valueLabel: "仅看我创建的" });
  }
  return chips;
});

const hasActiveFilters = computed(
  () =>
    Boolean(
      selectedProjectId.value ||
        selectedPeriodType.value ||
        mineOnly.value ||
        keyword.value.trim()
    )
);

function canEditPlanRow(row: PaymentPlanListItemWithHandlers): boolean {
  if (typeof row.availableActions?.canEdit === "boolean") {
    return row.availableActions.canEdit;
  }
  return isPaymentPlanEditableStatus(row.status) && canCreate.value;
}

const mobileCards = computed<BusinessMobileCard[]>(() =>
  items.value.map((row) => ({
    id: row.id,
    title: row.title,
    code: row.code,
    meta: `${row.projectName} · ${paymentPlanPeriodLabel(row.periodType)}（${row.periodStartDate} 至 ${row.periodEndDate}）`,
    status: paymentPlanStatusLabel(row.status),
    tone: paymentPlanStatusTone(row.status),
    amount: `表内 ${formatPlanMoney(row.ourCompanyTotalCents, "¥0.00")}`,
    facts: [
      ...(row.currentHandlerNames?.length || hasUpcomingApprovalTurn(row)
        ? [{
            label: LEDGER_PENDING_HANDLER_COLUMN_TITLE,
            value: appendUpcomingTurnMobileText(
              (row.currentHandlerNames ?? []).join(row.currentHandlerMode === "any" ? " / " : "、"),
              row
            )
          }]
        : []),
      { label: "表外拟付小计", value: formatPlanMoney(row.affiliateTotalCents, "¥0.00") },
      { label: "明细笔数", value: `${row.itemCount} 笔` },
      { label: "编制人", value: row.createdByUserName || "—" },
      { label: "更新时间", value: formatBeijingDateTime(row.updatedAt) }
    ],
    nextAction: canEditPlanRow(row) ? "查看/继续编辑" : "查看详情",
    to: `/项目资金计划/${encodeURIComponent(row.id)}`
  }))
);

async function loadCreateCapability() {
  try {
    createCapability.value = await fetchPaymentPlanCreateCapability(
      selectedProjectId.value || undefined
    );
  } catch {
    createCapability.value = null;
  }
}

async function loadProjects() {
  try {
    projects.value = await fetchProjects();
  } catch {
    projects.value = [];
  }
}

async function loadPlans(append = false) {
  const seq = ++loadSeq;
  if (append) {
    loadingMore.value = true;
  } else {
    loading.value = true;
  }
  loadError.value = "";
  try {
    const response = await fetchPaymentPlans({
      projectId: selectedProjectId.value || undefined,
      status: activeStatus.value === "all" ? undefined : activeStatus.value,
      periodType: selectedPeriodType.value || undefined,
      keyword: keyword.value.trim() || undefined,
      mineOnly: mineOnly.value || undefined,
      cursor: append ? (nextCursor.value ?? undefined) : undefined,
      limit: 20
    });
    if (seq !== loadSeq) return;
    items.value = append ? [...items.value, ...response.items] : response.items;
    totalCount.value = response.total;
    nextCursor.value = response.nextCursor;
  } catch (error) {
    if (seq !== loadSeq) return;
    loadError.value = formatUnknownApiError(error, "加载项目资金计划台账失败，请稍后重试");
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
      loadingMore.value = false;
    }
  }
}

function handleResetFilters() {
  selectedProjectId.value = "";
  selectedPeriodType.value = "";
  mineOnly.value = false;
  keyword.value = "";
  void loadPlans(false);
}

function handleRemoveChip(key: string) {
  if (key === "projectId") selectedProjectId.value = "";
  else if (key === "periodType") selectedPeriodType.value = "";
  else if (key === "mineOnly") mineOnly.value = false;
}

function openCreatePage() {
  if (!canCreate.value) return;
  const query = selectedProjectId.value ? { projectId: selectedProjectId.value } : undefined;
  void router.push({ path: "/项目资金计划/新建", query });
}

function openDetail(id: string) {
  void router.push(`/项目资金计划/${encodeURIComponent(id)}`);
}

watch([activeStatus, selectedProjectId, selectedPeriodType, mineOnly], () => {
  if (!syncingExternalQuery) void loadPlans(false);
});

watch(selectedProjectId, () => {
  if (!syncingExternalQuery) void loadCreateCapability();
});

onMounted(() => {
  void Promise.all([loadProjects(), loadCreateCapability(), loadPlans(false)]);
});
</script>

<template>
  <JgWorkbenchShell
    title="项目资金计划"
    subtitle="按单项目打包已签合同付款需求，支持表内与表外独立小计、多人审批与批后分流实付。"
    skeleton="ledger"
  >
    <template #actions>
      <JgActionButton
        theme="primary"
        size="medium"
        :disabled="!canCreate"
        :disabled-reason="createBlockedReason"
        data-testid="payment-plan-create-btn"
        @click="openCreatePage"
      >
        新建资金计划
      </JgActionButton>
    </template>

    <JgLedgerCard
      v-model:active-tab="activeStatus"
      :tabs="statusTabs"
      title="项目资金计划台账"
      :count-text="ledgerCountText"
      table-width-mode="wide"
      aria-label="项目资金计划台账"
    >
      <template #toolbar>
        <JgFilterBar
          v-model:keyword="keyword"
          filter-mode="server"
          embedded
          keyword-placeholder="搜索计划编号、标题或项目名称"
          keyword-aria-label="搜索资金计划编号或标题"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-search-button="true"
          :loading="loading"
          @search="loadPlans(false)"
          @reset="handleResetFilters"
          @remove-chip="handleRemoveChip"
        >
          <template #primary>
            <div class="plan-list__filter-field">
              <t-select
                v-model="selectedProjectId"
                :options="projectOptions"
                size="medium"
                filterable
                clearable
                placeholder="全部可见项目"
                aria-label="按项目筛选"
              />
            </div>
            <div class="plan-list__filter-field">
              <t-select
                v-model="selectedPeriodType"
                :options="periodTypeOptions"
                size="medium"
                placeholder="全部周期"
                aria-label="按周期筛选"
              />
            </div>
            <div class="plan-list__filter-check">
              <t-checkbox v-model="mineOnly">
                仅看我创建的
              </t-checkbox>
            </div>
          </template>
        </JgFilterBar>
      </template>

      <template
        v-if="isCompact && createCapability && !canCreate"
        #banners
      >
        <p
          class="plan-list__mobile-create-note"
          role="note"
          data-testid="payment-plan-mobile-create-note"
        >
          {{ createBlockedReason }}
        </p>
      </template>

      <JgResultState
        :loading="loading && items.length === 0"
        :has-results="items.length > 0"
        :error="loadError"
        empty-title="当前条件下暂无项目资金计划"
        :empty-description="canCreate ? '可按周、半月、月或自定义周期打包单个项目的已签合同付款需求。' : '当前岗位为只读或审批查看，暂无可查阅的项目资金计划，可调整筛选条件。'"
        :empty-actions="canCreate ? [{ label: '新建资金计划', to: '/项目资金计划/新建', primary: true }] : []"
        @retry="loadPlans(false)"
      >
        <div
          v-if="!isCompact"
          class="jg-desktop-record-list"
        >
          <JgLedgerTable
            row-key="id"
            size="small"
            table-width-mode="wide"
            scroll-mode="viewport"
            :preferences="tablePrefs"
            :data="items"
            :loading="loading"
          >
            <template #code="{ row }">
              <JgBusinessRecordLink
                :new-tab="false"
                business-type="project_fund_plan"
                :record-id="row.id"
                :label="row.code"
                mono
              />
            </template>
            <template #projectName="{ row }">
              {{ row.projectName }}
            </template>
            <template #title="{ row }">
              <div class="plan-list__title-cell">
                <strong>{{ row.title }}</strong>
                <span class="plan-list__period">
                  {{ paymentPlanPeriodLabel(row.periodType) }} · {{ row.periodStartDate }} 至 {{ row.periodEndDate }}
                </span>
              </div>
            </template>
            <template #ourCompanyTotalCents="{ row }">
              <span class="jg-money--outflow">{{ formatPlanMoney(row.ourCompanyTotalCents, "¥0.00") }}</span>
            </template>
            <template #affiliateTotalCents="{ row }">
              <span class="jg-money--outflow">{{ formatPlanMoney(row.affiliateTotalCents, "¥0.00") }}</span>
            </template>
            <template #itemCount="{ row }">
              <span class="jg-money">{{ row.itemCount }} 笔</span>
            </template>
            <template #status="{ row }">
              <JgStatusTag
                :label="paymentPlanStatusLabel(row.status)"
                :tone="paymentPlanStatusTone(row.status)"
              />
            </template>
            <template #currentHandler="{ row }">
              <JgPendingHandlerCell
                :names="row.currentHandlerNames"
                :mode="row.currentHandlerMode"
                :subtitle="row.currentHandlerSubtitle"
                :my-approval-turn-state="row.myApprovalTurnState"
                :nodes-ahead-count="row.nodesAheadCount"
                :my-upcoming-node-name="row.myUpcomingNodeName"
              />
            </template>
            <template #createdByUserName="{ row }">
              {{ row.createdByUserName || "—" }}
            </template>
            <template #updatedAt="{ row }">
              <span class="jg-mono-code">{{ formatBeijingDateTime(row.updatedAt) }}</span>
            </template>
            <template #actions="{ row }">
              <div class="plan-list__row-actions">
                <JgBusinessRecordLink
                  business-type="project_fund_plan"
                  :record-id="row.id"
                  label="查看详情"
                />
                <JgBusinessRecordLink
                  v-if="canEditPlanRow(row)"
                  :to="`/项目资金计划/${encodeURIComponent(row.id)}/编辑`"
                  label="继续编辑"
                />
              </div>
            </template>
          </JgLedgerTable>
        </div>

        <div
          v-else
          class="plan-list__mobile-wrap"
        >
          <BusinessMobileCards
            :items="mobileCards"
            :loading="loading"
            empty-text="当前条件下暂无项目资金计划"
            @open="openDetail"
          />
        </div>
      </JgResultState>

      <template
        v-if="nextCursor"
        #footer
      >
        <span>已加载 {{ items.length }} / {{ totalCount }} 份</span>
        <t-button
          size="small"
          variant="outline"
          :loading="loadingMore"
          @click="loadPlans(true)"
        >
          加载更多
        </t-button>
      </template>
    </JgLedgerCard>
  </JgWorkbenchShell>
</template>

<style scoped>
.plan-list__filter-field {
  min-width: var(--jg-layout-form-field-min-width-wide);
}

.plan-list__filter-check {
  display: inline-flex;
  align-items: center;
  min-height: 32px;
}

.plan-list__mobile-create-note {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.plan-list__title-cell {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
}

.plan-list__period {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.plan-list__row-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}

.plan-list__mobile-wrap {
  min-width: 0;
}

@media (max-width: 767px) {
  .plan-list__filter-field {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
  }
}
</style>
