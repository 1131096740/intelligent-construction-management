<template>
  <JgWorkbenchShell
    title="结算工作台"
    skeleton="ledger"
  >
    <template #actions>
      <JgBusinessRecordLink
        to="/结算台账"
        appearance="button-outline"
        size="medium"
        label="查看结算台账"
      />
      <JgBusinessRecordLink
        v-if="canRegisterSignedSettlement"
        to="/结算工作台/已签登记"
        appearance="button-primary"
        size="medium"
        label="已签结算登记"
      />
    </template>

    <JgLedgerCard
      v-model:active-tab="activeView"
      :tabs="workbenchTabs"
      title="结算记录"
      :count-text="filteredCountText"
      table-width-mode="auto"
      aria-label="结算工作台台账"
    >
      <template #tabs-extra>
        <JgActionButton
          v-if="canExportLedger"
          variant="outline"
          size="medium"
          :loading="exportLoading"
          :disabled="exportDisabled"
          :disabled-reason="exportDisabledReason"
          @click="exportSettlementLedger"
        >
          导出当前筛选
        </JgActionButton>
      </template>

      <template #toolbar>
        <JgFilterBar
          v-model:keyword="settlementFilters.keyword"
          v-model:expanded="showMoreFilters"
          filter-mode="server"
          embedded
          keyword-placeholder="搜索编号 / 合同 / 乙方 / 经办人"
          keyword-aria-label="搜索结算编号、合同、乙方或经办人"
          :active-filter-count="activeAdvancedFilterCount"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-search-button="true"
          :show-reset="true"
          :loading="ledgerLoading"
          @search="submitServerFilters"
          @reset="resetSettlementFilters"
          @remove-chip="removeFilterChip"
        >
          <template #primary>
            <div class="settlement-filter-select settlement-filter-select--project">
              <t-select
                v-model="settlementFilters.projectId"
                :options="projectFilterOptions"
                size="medium"
                filterable
                clearable
                placeholder="全部项目"
                aria-label="按所属项目筛选"
                @change="submitServerFilters"
              />
            </div>
            <div class="settlement-filter-select settlement-filter-select--status">
              <t-select
                v-model="settlementFilters.status"
                :options="settlementStatusFilterOptions"
                size="medium"
                clearable
                placeholder="全部状态"
                aria-label="按结算状态筛选"
                @change="submitServerFilters"
              />
            </div>
            <t-space
              size="small"
              class="settlement-quick-chips"
              role="group"
              aria-label="结算快捷筛选"
            >
              <t-button
                size="small"
                :variant="settlementFilters.status === 'approval_pending' ? 'base' : 'outline'"
                :theme="settlementFilters.status === 'approval_pending' ? 'primary' : 'default'"
                @click="applySettlementStatusPreset('approval_pending')"
              >
                待审批
              </t-button>
              <t-button
                size="small"
                :variant="settlementFilters.status === 'effective' ? 'base' : 'outline'"
                :theme="settlementFilters.status === 'effective' ? 'primary' : 'default'"
                @click="applySettlementStatusPreset('effective')"
              >
                已生效
              </t-button>
              <t-button
                size="small"
                :variant="settlementFilters.archiveStatus === 'pending_archive' ? 'base' : 'outline'"
                :theme="settlementFilters.archiveStatus === 'pending_archive' ? 'primary' : 'default'"
                @click="applySettlementArchivePreset('pending_archive')"
              >
                待归档
              </t-button>
            </t-space>
          </template>

          <template #advanced>
            <div class="settlement-advanced-field">
              <span class="settlement-advanced-field__label">归档状态</span>
              <t-select
                v-model="settlementFilters.archiveStatus"
                :options="settlementArchiveStatusFilterOptions"
                size="medium"
                clearable
                placeholder="全部归档状态"
                aria-label="按归档状态筛选"
                @change="submitServerFilters"
              />
            </div>
          </template>
        </JgFilterBar>
      </template>

      <template
        v-if="errorMessage"
        #banners
      >
        <BusinessFeedback
          state="error"
          title="结算记录暂时无法读取"
          :description="errorMessage"
          action-label="重新加载"
          @action="loadSettlementLedger"
        />
      </template>

      <div
        v-if="!compactRecords && !errorMessage"
        class="jg-desktop-record-list"
      >
        <JgLedgerTable
          v-if="ledgerLoading || settlementLedgerRows.length"
          scroll-mode="viewport"
          row-key="id"
          size="small"
          :data="settlementLedgerRows"
          :preferences="settlementTablePrefs"
          :foot-data="settlementPageFootData"
          :loading="ledgerLoading"
          :loading-props="{ delay: 200 }"
          :horizontal-scroll-affixed-bottom="true"
          empty-cell-text="—"
          @sort-change="handleSettlementSortChange"
          @reset-preferences="handleSettlementPreferencesReset"
        >
          <template #toolbar-left>
            <span class="settlement-toolbar-meta settlement-tabular">
              共 {{ lifecycleMeta.total }} 条结算记录
            </span>
          </template>
          <template #settlementNo="{ row }">
            <JgBusinessRecordLink
              :new-tab="false"
              :to="lifecycleRowRoute(row)"
              :label="row.settlementNo"
              mono
            />
          </template>
          <template #contractNo="{ row }">
            <span class="jg-mono-code">
              {{ row.contractNo || "—" }}
            </span>
          </template>
          <template #contractName="{ row }">
            {{ row.contractName || "—" }}
          </template>
          <template #counterparty="{ row }">
            {{ row.counterparty || "—" }}
          </template>
          <template #period="{ row }">
            {{ row.period || "—" }}
          </template>
          <template #amount="{ row }">
            <span class="jg-money">{{ row.amount }}</span>
          </template>
          <template #currentNode="{ row }">
            <div class="settlement-status-cell">
              <JgStatusTag
                :label="sanitizeLedgerDisplayText(row.currentNode, '—')"
                :tone="statusTagTheme(row.nodeTone)"
                size="small"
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
          <template #initiatorName="{ row }">
            {{ row.initiatorName || "—" }}
          </template>
          <template #createdAt="{ row }">
            <span class="settlement-tabular">{{ formatSettlementUpdatedAt(row.createdAt) }}</span>
          </template>
          <template #updatedAt="{ row }">
            <span class="settlement-tabular">{{ formatSettlementUpdatedAt(row.updatedAt) }}</span>
          </template>
          <template #returnReason="{ row }">
            <JgLedgerSummaryCell
              :text="activeView === 'all' ? (row.abandonReason || row.returnReason || '—') : (row.returnReason || '—')"
            />
          </template>
          <template #operation="{ row }">
            <JgBusinessRecordLink
              :new-tab="false"
              :to="lifecycleRowRoute(row)"
              size="small"
              :label="settlementRowOperationLabel(row, activeView)"
            />
          </template>
        </JgLedgerTable>

        <div
          v-else
          class="settlement-empty-wrap"
        >
          <JgResultState
            empty-title="当前条件下暂无结算记录"
            :empty-description="emptyStateDescription"
            :empty-actions="canRegisterSignedSettlement ? [{ label: '已签结算登记', to: '/结算工作台/已签登记', primary: true }] : []"
          />
        </div>
      </div>

      <template #mobile>
        <div
          v-if="compactRecords && !errorMessage"
          class="settlement-mobile-list"
          :aria-busy="ledgerLoading"
        >
          <t-loading
            v-if="ledgerLoading && !settlementLedgerRows.length"
            :delay="200"
            text="正在读取结算记录"
          />
          <template v-else-if="settlementLedgerRows.length">
            <JgMobileRecordCard
              v-for="row in settlementLedgerRows"
              :key="row.id"
              :title="row.project || row.contractName || row.settlementNo"
              :code="row.settlementNo"
              :subtitle="mobileSettlementSubtitle(row)"
              :status-label="sanitizeLedgerDisplayText(row.currentNode, '—')"
              :status-tone="statusTagTheme(row.nodeTone)"
              :amount="row.amount"
              amount-label="结算金额"
              :facts="mobileSettlementFacts(row)"
              :primary-action-label="settlementRowOperationLabel(row, activeView)"
              :primary-action-to="lifecycleRowRoute(row)"
              :primary-action-new-tab="false"
            >
              <template
                v-if="hasSettlementPendingHandler(row)"
                #extra
              >
                <div class="settlement-mobile-handler">
                  <span class="settlement-mobile-handler__label">当前待办人</span>
                  <JgPendingHandlerCell
                    :names="row.currentHandlerNames"
                    :mode="row.currentHandlerMode"
                    :subtitle="row.currentHandlerSubtitle"
                    :fallback="row.pendingOwner"
                    :my-approval-turn-state="row.myApprovalTurnState"
                    :nodes-ahead-count="row.nodesAheadCount"
                    :my-upcoming-node-name="row.myUpcomingNodeName"
                  />
                </div>
              </template>
            </JgMobileRecordCard>
          </template>
          <JgResultState
            v-else
            empty-title="当前条件下暂无结算记录"
            :empty-description="emptyStateDescription"
            :empty-actions="canRegisterSignedSettlement ? [{ label: '已签结算登记', to: '/结算工作台/已签登记', primary: true }] : []"
          />
        </div>
      </template>

      <template #footer>
        <div class="settlement-footer__meta">
          <span
            v-if="!errorMessage"
            class="settlement-footer__count settlement-tabular"
          >
            共 {{ lifecycleMeta.total }} 条（第 {{ lifecycleMeta.page }} / {{ Math.max(1, lifecycleMeta.totalPages) }} 页）
          </span>
          <span class="settlement-footer__scope">
            {{ errorMessage ? "数据成功加载后，将在此说明本次展示范围。" : settlementPaginationBlockReason }}
          </span>
        </div>

        <t-pagination
          v-if="!errorMessage && lifecycleMeta.total > 0"
          :current="lifecycleMeta.page"
          :page-size="lifecycleMeta.pageSize"
          :total="lifecycleMeta.total"
          :page-size-options="[10, 20, 50, 100]"
          size="small"
          @current-change="changeLifecyclePage"
          @page-size-change="changeLifecyclePageSize"
        />
      </template>
    </JgLedgerCard>
  </JgWorkbenchShell>
</template>

<script setup lang="ts">
import type { SettlementWorkbenchView } from "@jiangkong/shared-domain";
import { computed, onMounted, reactive, ref, toRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  downloadSettlementLedgerExport,
  fetchProjects,
  fetchSettlementWorkbenchLedger,
  type SettlementLifecycleLedgerRow
} from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { useTablePreferences } from "../../app/use-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../components/JgMobileRecordCard.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import { hasUpcomingApprovalTurn } from "../../components/jg-pending-handler.helpers";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { toastError, toastSuccess } from "../../lib/feedback-toast";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import {
  formatTenThousandthsBigIntYuan,
  sumDisplayAmountsScaled
} from "../../lib/ledger-totals";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import { useUrlTableQuery } from "../../lib/use-url-table-query";
import {
  canExportContractSettlementLedger,
  canManageSettlementRecords
} from "../business-readonly-access";
import {
  DEFAULT_SETTLEMENT_LEDGER_SORT,
  SETTLEMENT_LEDGER_COLUMN_DEFINITIONS,
  SETTLEMENT_WORKBENCH_ARCHIVE_STATUS_VALUES,
  SETTLEMENT_WORKBENCH_STATUS_VALUES,
  buildSettlementFilterChips,
  emptySettlementLedgerFilters,
  formatSettlementUpdatedAt,
  hasMeaningfulReturnReason,
  resolveNextSettlementTableSort,
  settlementArchiveStatusFilterOptions,
  settlementPaginationBlockReason,
  settlementRowOperationLabel,
  settlementStatusFilterOptions,
  toSettlementSortQueryParam,
  type SettlementLedgerRow,
  type SettlementTone
} from "./settlement-list.config";
import type { PersonalTableSort } from "../../app/personal-table-preferences";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();

const roleKeys = computed(() => auth.user?.roleKeys ?? []);
const canRegisterSignedSettlement = computed(() =>
  roleKeys.value.some((role) => role === "contract_staff" || role === "contract_director")
);
const canManageSettlements = computed(() => canManageSettlementRecords(roleKeys.value));
const canExportLedger = computed(() => canExportContractSettlementLedger(roleKeys.value));

const lifecycleViewValues = new Set<SettlementWorkbenchView>([
  "pending_action",
  "my_drafts",
  "in_approval",
  "pending_archive",
  "effective",
  "all"
]);

function routeLifecycleView(value: unknown): SettlementWorkbenchView {
  const legacyViews: Record<string, SettlementWorkbenchView> = {
    formal_ledger: "all",
    returned_for_revision: "pending_action",
    ended: "all"
  };
  const requested =
    typeof value === "string"
      ? (legacyViews[value] ??
        (lifecycleViewValues.has(value as SettlementWorkbenchView)
          ? (value as SettlementWorkbenchView)
          : "all"))
      : "all";
  return !canManageSettlements.value && requested === "my_drafts" ? "all" : requested;
}

const activeView = ref<SettlementWorkbenchView>(routeLifecycleView(route.query.view));
const errorMessage = ref("");
const settlementLedgerRows = ref<(SettlementLedgerRow & SettlementLifecycleLedgerRow)[]>([]);
const settlementFilters = reactive(emptySettlementLedgerFilters());
const ledgerLoading = ref(false);
const exportLoading = ref(false);
const showMoreFilters = ref(false);
const compactRecords = useCompactViewport();
const projectOptions = ref<Array<{ id: string; label: string; name: string }>>([]);

const settlementTablePrefs = useTablePreferences<SettlementLedgerRow>({
  pageId: "settlement-ledger",
  schemaVersion: 5,
  userId: () => auth.user?.id,
  columns: SETTLEMENT_LEDGER_COLUMN_DEFINITIONS,
  defaultSort: DEFAULT_SETTLEMENT_LEDGER_SORT
});
let lastAppliedSettlementSort: PersonalTableSort | null = settlementTablePrefs.sort.value
  ? { ...settlementTablePrefs.sort.value }
  : { ...DEFAULT_SETTLEMENT_LEDGER_SORT };

const lifecycleSummary = ref({
  pending_action: 0,
  my_drafts: 0,
  in_approval: 0,
  pending_archive: 0,
  effective: 0,
  all: 0
});
const lifecycleMeta = ref({
  page: 1,
  pageSize: 20,
  total: 0,
  totalPages: 0
});

const workbenchTabs = computed<JgLedgerCardTab[]>(() => {
  const tabs: JgLedgerCardTab[] = [
    { value: "pending_action", label: "待我办理", count: lifecycleSummary.value.pending_action }
  ];
  if (canManageSettlements.value) {
    tabs.push({ value: "my_drafts", label: "历史草稿", count: lifecycleSummary.value.my_drafts });
  }
  tabs.push(
    { value: "in_approval", label: "审批中", count: lifecycleSummary.value.in_approval },
    { value: "pending_archive", label: "待归档", count: lifecycleSummary.value.pending_archive },
    { value: "effective", label: "已生效", count: lifecycleSummary.value.effective },
    { value: "all", label: "全部结算", count: lifecycleSummary.value.all }
  );
  return tabs;
});

const projectFilterOptions = computed(() => [
  { label: "全部项目", value: "" },
  ...projectOptions.value.map((project) => ({ label: project.label, value: project.id }))
]);

const projectLabelMap = computed(
  () => new Map(projectOptions.value.map((project) => [project.id, project.label]))
);

const activeFilterChips = computed(() =>
  buildSettlementFilterChips(settlementFilters, projectLabelMap.value)
);
const activeAdvancedFilterCount = computed(() => (settlementFilters.archiveStatus ? 1 : 0));
const hasActiveFilters = computed(() => activeFilterChips.value.length > 0);
const filteredCountText = computed(() => {
  if (errorMessage.value || !hasActiveFilters.value) return "";
  const matchedCount = lifecycleMeta.value.total;
  return `已筛选 ${matchedCount} 条`;
});

const exportDisabled = computed(() => ledgerLoading.value || Boolean(errorMessage.value));
const exportDisabledReason = computed(() => {
  if (errorMessage.value) return "结算记录暂不可用，请先重新加载后再导出";
  if (ledgerLoading.value) return "正在读取结算记录，请稍候";
  return "";
});

const emptyStateDescription = computed(() =>
  canRegisterSignedSettlement.value
    ? "可以调整筛选条件；如需登记新结算，请选择「已签结算登记」。"
    : "可以调整筛选条件，或稍后再次查看当前权限范围内的结算记录。"
);

const settlementPageFootData = computed(() => {
  if (!settlementLedgerRows.value.length) return [];
  const { totalTenThousandths, count } = sumDisplayAmountsScaled(
    settlementLedgerRows.value.map((row) => row.amount)
  );
  const firstColKey = String(settlementTablePrefs.resolvedColumns.value[0]?.colKey ?? "settlementNo");
  return [
    {
      [firstColKey]: `本页合计（${settlementLedgerRows.value.length} 笔）`,
      amount: count > 0 ? formatTenThousandthsBigIntYuan(totalTenThousandths) : "—"
    }
  ];
});

function hasSettlementPendingHandler(row: SettlementLedgerRow & SettlementLifecycleLedgerRow): boolean {
  if (hasUpcomingApprovalTurn(row)) return true;
  if (Array.isArray(row.currentHandlerNames) && row.currentHandlerNames.length > 0) return true;
  const owner = (row.pendingOwner ?? "").trim();
  return Boolean(owner && owner !== "-" && owner !== "—" && owner !== "无");
}

function mobileSettlementSubtitle(row: SettlementLedgerRow & SettlementLifecycleLedgerRow): string {
  return [
    row.contractName || row.contractNo,
    row.counterparty && row.counterparty !== "-" ? row.counterparty : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

function mobileSettlementFacts(row: SettlementLedgerRow & SettlementLifecycleLedgerRow): JgMobileRecordFact[] {
  return [
    { key: "period", label: "结算期间", value: row.period || "—" },
    { key: "initiatorName", label: "经办人", value: row.initiatorName || "—" },
    { key: "createdAt", label: "提交时间", value: formatSettlementUpdatedAt(row.createdAt), mono: true },
    { key: "updatedAt", label: "更新时间", value: formatSettlementUpdatedAt(row.updatedAt), mono: true },
    ...(hasMeaningfulReturnReason(row)
      ? [{ key: "returnReason", label: "退回/终止原因", value: row.abandonReason || row.returnReason || "—", fullWidth: true }]
      : [])
  ];
}

const syncedSettlementPage = computed({
  get: () => lifecycleMeta.value.page,
  set: (value: number) => {
    lifecycleMeta.value.page = value;
  }
});

const pendingLegacyProjectAlias = ref(
  typeof route.query.project === "string" ? route.query.project.trim() : ""
);
let syncingExternalSettlementQuery = false;
const settlementUrlSync = useUrlTableQuery({
  route,
  router,
  syncFn: useUrlQuerySync,
  keyword: toRef(settlementFilters, "keyword"),
  projectId: toRef(settlementFilters, "projectId"),
  page: syncedSettlementPage,
  stripLegacyProjectAlias: false,
  normalizeLegacyProject: (raw) => {
    const matched = projectOptions.value.find(
      (project) => project.id === raw || project.name === raw
    );
    if (matched) {
      pendingLegacyProjectAlias.value = "";
      return matched.id;
    }
    if (!projectOptions.value.length) {
      pendingLegacyProjectAlias.value = raw;
      return /[\u4e00-\u9fff]/u.test(raw) ? "" : raw;
    }
    pendingLegacyProjectAlias.value = "";
    return "";
  },
  fields: {
    view: {
      type: "enum",
      state: activeView,
      allowed: Array.from(lifecycleViewValues),
      defaultValue: "all",
      parse: routeLifecycleView,
      keepDefault: true,
      debounceMs: 0
    },
    status: {
      type: "enum",
      state: toRef(settlementFilters, "status"),
      allowed: ["", ...SETTLEMENT_WORKBENCH_STATUS_VALUES],
      defaultValue: "",
      debounceMs: 0
    },
    archiveStatus: {
      type: "enum",
      state: toRef(settlementFilters, "archiveStatus"),
      allowed: ["", ...SETTLEMENT_WORKBENCH_ARCHIVE_STATUS_VALUES],
      defaultValue: "",
      debounceMs: 0
    }
  },
  onExternalSync: () => {
    syncingExternalSettlementQuery = true;
    void loadSettlementLedger();
    queueMicrotask(() => {
      syncingExternalSettlementQuery = false;
    });
  }
});

function lifecycleRowRoute(row: SettlementLedgerRow) {
  if (row.lifecycleKind !== "formal_record") {
    return {
      path: "/结算工作台/新建",
      query: { draftId: row.id, project: row.projectId }
    };
  }
  return `/结算管理/${encodeURIComponent(row.settlementId ?? row.id)}`;
}

function submitServerFilters() {
  lifecycleMeta.value.page = 1;
  void loadSettlementLedger();
}

function applySettlementStatusPreset(status: string) {
  const nextStatus = settlementFilters.status === status ? "" : status;
  settlementUrlSync.applyPreset(
    () => {
      settlementFilters.status = nextStatus as typeof settlementFilters.status;
    },
    { afterApply: () => void loadSettlementLedger() }
  );
}

function applySettlementArchivePreset(archiveStatus: string) {
  const nextArchive = settlementFilters.archiveStatus === archiveStatus ? "" : archiveStatus;
  settlementUrlSync.applyPreset(
    () => {
      settlementFilters.archiveStatus = nextArchive as typeof settlementFilters.archiveStatus;
    },
    { afterApply: () => void loadSettlementLedger() }
  );
}

function resetSettlementFilters() {
  settlementUrlSync.resetFilters(
    () => {
      Object.assign(settlementFilters, emptySettlementLedgerFilters());
    },
    { preserveKeys: ["view"], afterReset: () => void loadSettlementLedger() }
  );
}

function removeFilterChip(key: string) {
  if (key === "keyword") settlementFilters.keyword = "";
  else if (key === "projectId") settlementFilters.projectId = "";
  else if (key === "status") settlementFilters.status = "";
  else if (key === "archiveStatus") settlementFilters.archiveStatus = "";
  lifecycleMeta.value.page = 1;
  void loadSettlementLedger();
}

function handleSettlementSortChange() {
  const nextSort = resolveNextSettlementTableSort(
    settlementTablePrefs.sort.value,
    lastAppliedSettlementSort,
    DEFAULT_SETTLEMENT_LEDGER_SORT
  );
  if (
    settlementTablePrefs.sort.value?.key !== nextSort.key ||
    settlementTablePrefs.sort.value?.direction !== nextSort.direction
  ) {
    settlementTablePrefs.setSort(nextSort);
  }
  lastAppliedSettlementSort = { ...nextSort };
  lifecycleMeta.value.page = 1;
  void loadSettlementLedger();
}

function handleSettlementPreferencesReset() {
  lastAppliedSettlementSort = settlementTablePrefs.sort.value
    ? { ...settlementTablePrefs.sort.value }
    : { ...DEFAULT_SETTLEMENT_LEDGER_SORT };
  lifecycleMeta.value.page = 1;
  void loadSettlementLedger();
}

function applyLegacyRouteProjectFilter(value: unknown) {
  if (settlementFilters.projectId || typeof value !== "string" || !value.trim()) return;
  const trimmed = value.trim();
  const matched = projectOptions.value.find(
    (project) => project.id === trimmed || project.name === trimmed
  );
  if (matched) {
    settlementFilters.projectId = matched.id;
  } else if (!projectOptions.value.length) {
    settlementFilters.projectId = trimmed;
  }
}

let activeRequestSeq = 0;

async function loadSettlementLedger() {
  const requestSeq = ++activeRequestSeq;
  ledgerLoading.value = true;
  errorMessage.value = "";
  try {
    const sortParam = toSettlementSortQueryParam(settlementTablePrefs.sort.value);
    const queryFilters = {
      ...(settlementFilters.keyword.trim() ? { keyword: settlementFilters.keyword.trim() } : {}),
      ...(settlementFilters.projectId ? { projectId: settlementFilters.projectId } : {}),
      ...(settlementFilters.status ? { status: settlementFilters.status } : {}),
      ...(settlementFilters.archiveStatus
        ? { archiveStatus: settlementFilters.archiveStatus }
        : {}),
      ...(sortParam ? { sort: sortParam } : {})
    };
    const result = await fetchSettlementWorkbenchLedger(
      activeView.value,
      lifecycleMeta.value.page,
      lifecycleMeta.value.pageSize,
      Object.keys(queryFilters).length ? queryFilters : undefined
    );
    if (requestSeq !== activeRequestSeq) return;
    settlementLedgerRows.value = result.rows;
    lifecycleSummary.value = result.summary;
    lifecycleMeta.value = result.meta;
  } catch (error) {
    if (requestSeq !== activeRequestSeq) return;
    const reason = formatUnknownApiError(error, "结算台账读取失败，请检查网络与权限后重试。");
    errorMessage.value = `结算记录读取失败：${reason}。这不代表当前没有结算记录；本页统计与台账暂不可用于判断，请检查网络与权限后重试。`;
  } finally {
    if (requestSeq === activeRequestSeq) {
      ledgerLoading.value = false;
    }
  }
}

async function loadProjectOptions() {
  try {
    const projects = await fetchProjects();
    projectOptions.value = projects.map((project) => ({
      id: project.id,
      name: project.name,
      label: project.code ? `${project.code} · ${project.name}` : project.name
    }));
    const legacyValue =
      pendingLegacyProjectAlias.value ||
      (typeof route.query.project === "string" ? route.query.project.trim() : "");
    if (legacyValue) {
      pendingLegacyProjectAlias.value = "";
      const matched = projectOptions.value.find(
        (project) => project.id === legacyValue || project.name === legacyValue
      );
      if (matched) {
        const changed = settlementFilters.projectId !== matched.id;
        settlementFilters.projectId = matched.id;
        const nextQuery = { ...route.query } as Record<string, unknown>;
        delete nextQuery.project;
        nextQuery.projectId = matched.id;
        void router.replace({ path: route.path, query: nextQuery as Record<string, string>, hash: route.hash });
        if (changed) {
          lifecycleMeta.value.page = 1;
          void loadSettlementLedger();
        }
      }
    }
  } catch {
    // 保持空列表，不影响主台账读取
  }
}

function changeLifecyclePage(page: number) {
  lifecycleMeta.value.page = page;
  void loadSettlementLedger();
}

function changeLifecyclePageSize(pageSize: number) {
  lifecycleMeta.value.pageSize = pageSize;
  lifecycleMeta.value.page = 1;
  void loadSettlementLedger();
}

async function exportSettlementLedger() {
  exportLoading.value = true;
  try {
    const sortParam = toSettlementSortQueryParam(settlementTablePrefs.sort.value);
    await downloadSettlementLedgerExport({
      view: activeView.value,
      ...(settlementFilters.keyword.trim() ? { keyword: settlementFilters.keyword.trim() } : {}),
      ...(settlementFilters.projectId ? { projectId: settlementFilters.projectId } : {}),
      ...(settlementFilters.status ? { status: settlementFilters.status } : {}),
      ...(settlementFilters.archiveStatus
        ? { archiveStatus: settlementFilters.archiveStatus }
        : {}),
      ...(sortParam ? { sort: sortParam } : {})
    });
    toastSuccess("结算台账已导出，内容仅包含当前账号可见范围。");
  } catch (error) {
    toastError(formatUnknownApiError(error, "结算台账导出失败，请检查网络与权限后重试。"));
  } finally {
    exportLoading.value = false;
  }
}

function statusTagTheme(tone: SettlementTone) {
  return tone;
}

watch(
  () => settlementTablePrefs.storageKey.value,
  () => {
    lastAppliedSettlementSort = settlementTablePrefs.sort.value
      ? { ...settlementTablePrefs.sort.value }
      : { ...DEFAULT_SETTLEMENT_LEDGER_SORT };
  }
);
watch(() => route.query.project, applyLegacyRouteProjectFilter, { immediate: true });
watch(activeView, () => {
  if (syncingExternalSettlementQuery) return;
  lifecycleMeta.value.page = 1;
  void loadSettlementLedger();
});

onMounted(() => {
  if (route.query.view !== activeView.value) {
    settlementUrlSync.flush();
  }
  void loadProjectOptions();
  void loadSettlementLedger();
});
</script>

<style scoped>
.settlement-filter-select {
  min-width: 0;
  flex: 0 0 auto;
}

.settlement-filter-select--project {
  width: 180px;
}

.settlement-filter-select--status {
  width: 150px;
}

.settlement-quick-chips {
  flex-wrap: wrap;
}

.settlement-advanced-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 180px;
}

.settlement-advanced-field__label {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.settlement-toolbar-meta {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.settlement-tabular {
  font-variant-numeric: tabular-nums;
}

.settlement-status-cell {
  display: inline-flex;
  align-items: center;
  padding-right: var(--jg-space-xs);
  white-space: nowrap;
}

.settlement-empty-wrap {
  padding: var(--jg-space-xl) var(--jg-space-lg);
}

:deep(.t-table th.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-muted);
}

:deep(.t-table tbody > tr > td.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-surface);
}

:deep(.t-table tbody > tr:nth-child(even) > td.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-zebra);
}

:deep(.t-table tbody > tr:hover > td.t-table__cell--fixed-right),
:deep(.t-table tbody > tr.t-table__row--hover > td.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-table-hover);
}

:deep(.t-table__content--scrollable-to-right .t-table__cell--fixed-right-first) {
  border-left: var(--jg-border-width-base) solid var(--jg-color-border);
}

.settlement-footer__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-md);
  min-width: 0;
}

.settlement-footer__count {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  white-space: nowrap;
}

.settlement-footer__scope {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.settlement-compact :deep(td) {
  overflow-wrap: anywhere;
}

.settlement-compact :deep(th) {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.settlement-compact__meta {
  display: block;
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.settlement-compact__status {
  margin-top: var(--jg-space-xs);
}

.settlement-compact details {
  margin-top: var(--jg-space-xs);
}

.settlement-compact summary {
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-meta);
  cursor: pointer;
}

.settlement-compact dl {
  display: grid;
  gap: var(--jg-space-xs);
  margin: var(--jg-space-xs) 0 0;
}

.settlement-compact dl > div {
  display: grid;
  gap: var(--jg-space-xs);
}

.settlement-compact dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.settlement-compact dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
}

@container jg-page (max-width: 620px) {
  .settlement-filter-select--project,
  .settlement-filter-select--status,
  .settlement-advanced-field {
    width: 100%;
    min-width: 0;
    flex: 1 1 100%;
  }
}

@media (max-width: 767px) {
  .settlement-filter-select--project,
  .settlement-filter-select--status,
  .settlement-advanced-field {
    width: 100%;
    min-width: 0;
    flex: 1 1 100%;
  }
}
</style>
