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
        <t-popup
          v-model:visible="showColumnSettings"
          trigger="click"
          placement="bottom-right"
          destroy-on-close
        >
          <t-button
            variant="text"
            size="medium"
          >
            列设置
          </t-button>
          <template #content>
            <div class="settlement-column-popup">
              <div class="settlement-column-popup__bar">
                <strong>显示列与列宽</strong>
                <t-button
                  variant="text"
                  size="small"
                  @click="resetSettlementColumnPreferences"
                >
                  恢复默认 8 列
                </t-button>
              </div>
              <LedgerColumnSettings
                :columns="settlementColumnSettingOptions"
                :visible-column-keys="visibleSettlementColumnKeys"
                :column-order="columnOrder"
                :column-widths="columnWidths"
                @update:visible-column-keys="onVisibleColumnsChange"
                @update:column-order="onColumnOrderChange"
                @update:column-widths="onColumnWidthsChange"
              />
            </div>
          </template>
        </t-popup>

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
        v-if="!errorMessage"
        class="jg-desktop-record-list"
      >
        <t-table
          v-if="ledgerLoading || settlementLedgerRows.length"
          row-key="id"
          size="small"
          table-layout="fixed"
          :columns="visibleSettlementLedgerColumns"
          :data="settlementLedgerRows"
          :foot-data="settlementPageFootData"
          :header-affixed-top="LEDGER_STICKY_HEADER_AFFIX"
          :loading="ledgerLoading"
          :loading-props="{ delay: 200 }"
          horizontal-scroll-affixed-bottom
        >
          <template #settlementNo="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="lifecycleRowRoute(row)"
              :label="row.settlementNo"
              mono
            />
          </template>
          <template #contractNo="{ row }">
            <span
              class="jg-mono-code settlement-cell-ellipsis"
              :title="row.contractNo || ''"
            >
              {{ row.contractNo || "—" }}
            </span>
          </template>
          <template #amount="{ row }">
            <span class="jg-money">{{ row.amount }}</span>
          </template>
          <template #currentNode="{ row }">
            <JgStatusTag
              :label="row.currentNode"
              :tone="statusTagTheme(row.nodeTone)"
              size="small"
            />
          </template>
          <template #updatedAt="{ row }">
            <span class="settlement-tabular">{{ formatSettlementUpdatedAt(row.updatedAt) }}</span>
          </template>
          <template #returnReason="{ row }">
            {{ activeView === 'all' ? (row.abandonReason || row.returnReason || '—') : (row.returnReason || '—') }}
          </template>
          <template #operation="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="lifecycleRowRoute(row)"
              size="small"
              :label="settlementRowOperationLabel(row, activeView)"
            />
          </template>
        </t-table>

        <div
          v-else
          class="settlement-empty-wrap"
        >
          <EmptyBusinessState
            title="当前条件下暂无结算记录"
            :description="emptyStateDescription"
            :actions="canRegisterSignedSettlement ? [{ label: '已签结算登记', to: '/结算工作台/已签登记' }] : []"
          />
        </div>
      </div>

      <template #mobile>
        <div
          v-if="!errorMessage"
          :aria-busy="ledgerLoading"
        >
          <BusinessFeedback
            v-if="ledgerLoading"
            state="loading"
            title="正在读取结算记录"
            description=""
          />
          <t-table
            v-else-if="settlementLedgerRows.length"
            class="settlement-compact"
            aria-label="结算记录"
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="compactColumns"
            :data="settlementLedgerRows"
          >
            <template #settlementNo="{ row }">
              <strong class="jg-mono-code">{{ row.settlementNo }}</strong>
              <span class="settlement-compact__meta">{{ row.project }}</span>
              <span class="settlement-compact__meta jg-mono-code">{{ row.contractNo }}</span>
              <span
                v-if="row.counterparty && row.counterparty !== '-'"
                class="settlement-compact__meta"
              >{{ row.counterparty }}</span>
              <details v-if="compactDetailColumns.length">
                <summary>办理信息</summary>
                <dl>
                  <div
                    v-for="column in compactDetailColumns"
                    :key="column.colKey"
                  >
                    <dt>{{ column.title }}</dt>
                    <dd>
                      {{
                        column.colKey === "returnReason"
                          ? activeView === "all"
                            ? row.abandonReason || row.returnReason || "—"
                            : row.returnReason || "—"
                          : (row[column.colKey as keyof SettlementLedgerRow] ?? "—")
                      }}
                    </dd>
                  </div>
                </dl>
              </details>
            </template>
            <template #amount="{ row }">
              <strong class="jg-money">{{ row.amount }}</strong>
              <div class="settlement-compact__status">
                <JgStatusTag
                  :label="row.currentNode"
                  :tone="statusTagTheme(row.nodeTone)"
                  size="small"
                />
              </div>
              <JgBusinessRecordLink
                :new-tab="true"
                :to="lifecycleRowRoute(row)"
                size="small"
                :label="settlementRowOperationLabel(row, activeView)"
              />
            </template>
          </t-table>
          <EmptyBusinessState
            v-else
            title="当前条件下暂无结算记录"
            :description="emptyStateDescription"
            :actions="canRegisterSignedSettlement ? [{ label: '已签结算登记', to: '/结算工作台/已签登记' }] : []"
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
  downloadSignedSettlementLedgerExport,
  fetchProjects,
  fetchSettlementWorkbenchLedger,
  fetchSignedSettlementLedger,
  type SettlementLifecycleLedgerRow
} from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  normalizeColumnOrder,
  normalizeColumnWidths,
  normalizeVisibleColumnKeys,
  readPersonalTablePreferences,
  writePersonalTablePreferences
} from "../../app/personal-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import LedgerColumnSettings from "../../components/LedgerColumnSettings.vue";
import { toastError, toastSuccess } from "../../lib/feedback-toast";
import {
  LEDGER_STICKY_HEADER_AFFIX,
  formatCentsBigIntYuan,
  sumDisplayAmounts
} from "../../lib/ledger-totals";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import {
  canExportContractSettlementLedger,
  canManageSettlementRecords
} from "../business-readonly-access";
import {
  DEFAULT_VISIBLE_SETTLEMENT_COLUMN_KEYS,
  SETTLEMENT_WORKBENCH_ARCHIVE_STATUS_VALUES,
  SETTLEMENT_WORKBENCH_STATUS_VALUES,
  buildSettlementFilterChips,
  emptySettlementLedgerFilters,
  formatSettlementUpdatedAt,
  hasMeaningfulReturnReason,
  settlementArchiveStatusFilterOptions,
  settlementLedgerColumns,
  settlementPaginationBlockReason,
  settlementRowOperationLabel,
  settlementStatusFilterOptions,
  type SettlementLedgerRow,
  type SettlementTone
} from "./settlement-list.config";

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
const showColumnSettings = ref(false);
const showMoreFilters = ref(false);
const projectOptions = ref<Array<{ id: string; label: string; name: string }>>([]);

const configurableSettlementColumnKeys = settlementLedgerColumns
  .map((column) => String(column.colKey))
  .filter((key) => key !== "operation");
const visibleSettlementColumnKeys = ref<string[]>([...DEFAULT_VISIBLE_SETTLEMENT_COLUMN_KEYS]);
const columnOrder = ref<string[]>([...configurableSettlementColumnKeys]);
const columnWidths = ref<Record<string, number>>({});
const hasCustomColumnPreference = ref(false);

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

const settlementPreferenceStorageKey = computed(() =>
  auth.user?.id ? `jiangkong:web-admin:settlement-ledger-v3:${auth.user.id}` : ""
);

const settlementColumnSettingOptions = computed(() =>
  settlementLedgerColumns
    .filter((column) => column.colKey !== "operation")
    .map((column) => ({
      key: String(column.colKey),
      label: String(column.title),
      required: column.colKey === "settlementNo"
    }))
);

const visibleSettlementLedgerColumns = computed(() => {
  const columnMap = new Map(
    settlementLedgerColumns.map((column) => [String(column.colKey), column])
  );
  const visible = new Set(visibleSettlementColumnKeys.value);
  visible.add("settlementNo");
  if (
    !hasCustomColumnPreference.value &&
    activeView.value === "pending_action" &&
    settlementLedgerRows.value.some(hasMeaningfulReturnReason)
  ) {
    visible.add("returnReason");
  }

  const ordered = columnOrder.value
    .filter((key) => visible.has(key))
    .map((key) => {
      const base = columnMap.get(key);
      if (!base) return null;
      const customWidth = columnWidths.value[key];
      return customWidth ? { ...base, width: customWidth } : base;
    })
    .filter((column): column is NonNullable<typeof column> => Boolean(column));

  const operationColumn = columnMap.get("operation");
  return operationColumn ? [...ordered, operationColumn] : ordered;
});

const settlementPageFootData = computed(() => {
  if (!settlementLedgerRows.value.length) return [];
  const { totalCents, count } = sumDisplayAmounts(
    settlementLedgerRows.value.map((row) => row.amount)
  );
  const firstColKey = String(visibleSettlementLedgerColumns.value[0]?.colKey ?? "settlementNo");
  return [
    {
      [firstColKey]: `本页合计（${settlementLedgerRows.value.length} 笔）`,
      amount: count > 0 ? formatCentsBigIntYuan(totalCents) : "—"
    }
  ];
});

const compactColumns = [
  { colKey: "settlementNo", title: "结算编号" },
  { colKey: "amount", title: "结算金额", align: "right" as const }
];
const compactDetailColumns = computed(() =>
  visibleSettlementLedgerColumns.value.filter(
    (column) =>
      ![
        "settlementNo",
        "project",
        "contractNo",
        "counterparty",
        "amount",
        "currentNode",
        "operation"
      ].includes(String(column.colKey ?? ""))
  )
);

const syncedSettlementPage = computed({
  get: () => lifecycleMeta.value.page,
  set: (value: number) => {
    lifecycleMeta.value.page = value;
  }
});

let syncingExternalSettlementQuery = false;
const settlementUrlSync = useUrlQuerySync({
  route,
  router,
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
    q: { type: "string", state: toRef(settlementFilters, "keyword") },
    projectId: { type: "string", state: toRef(settlementFilters, "projectId"), debounceMs: 0 },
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
    },
    page: { type: "page", state: syncedSettlementPage }
  },
  onExternalSync: () => {
    syncingExternalSettlementQuery = true;
    void loadSettlementLedger();
    queueMicrotask(() => {
      syncingExternalSettlementQuery = false;
    });
  }
});

function lifecycleRowRoute(row: SettlementLedgerRow & SettlementLifecycleLedgerRow) {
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

function resetSettlementFilters() {
  Object.assign(settlementFilters, emptySettlementLedgerFilters());
  lifecycleMeta.value.page = 1;
  void loadSettlementLedger();
}

function removeFilterChip(key: string) {
  if (key === "keyword") settlementFilters.keyword = "";
  else if (key === "projectId") settlementFilters.projectId = "";
  else if (key === "status") settlementFilters.status = "";
  else if (key === "archiveStatus") settlementFilters.archiveStatus = "";
  lifecycleMeta.value.page = 1;
  void loadSettlementLedger();
}

function onVisibleColumnsChange(next: string[]) {
  const normalized = normalizeVisibleColumnKeys(
    next.includes("settlementNo") ? next : ["settlementNo", ...next],
    configurableSettlementColumnKeys
  );
  visibleSettlementColumnKeys.value = normalized;
  hasCustomColumnPreference.value = true;
  saveSettlementColumnPreferences();
}

function onColumnOrderChange(next: string[]) {
  columnOrder.value = normalizeColumnOrder(next, configurableSettlementColumnKeys);
  hasCustomColumnPreference.value = true;
  saveSettlementColumnPreferences();
}

function onColumnWidthsChange(next: Record<string, number>) {
  columnWidths.value = normalizeColumnWidths(next, configurableSettlementColumnKeys);
  hasCustomColumnPreference.value = true;
  saveSettlementColumnPreferences();
}

function resetSettlementColumnPreferences() {
  visibleSettlementColumnKeys.value = [...DEFAULT_VISIBLE_SETTLEMENT_COLUMN_KEYS];
  columnOrder.value = [...configurableSettlementColumnKeys];
  columnWidths.value = {};
  hasCustomColumnPreference.value = false;
  const storageKey = settlementPreferenceStorageKey.value;
  const storage = getPreferenceStorage();
  if (storage && storageKey) {
    try {
      storage.removeItem(storageKey);
    } catch {
      // ignore storage errors
    }
  }
}

function loadSettlementColumnPreferences() {
  const storageKey = settlementPreferenceStorageKey.value;
  const storage = getPreferenceStorage();
  if (!storageKey || !storage || !storage.getItem(storageKey)) {
    visibleSettlementColumnKeys.value = [...DEFAULT_VISIBLE_SETTLEMENT_COLUMN_KEYS];
    columnOrder.value = [...configurableSettlementColumnKeys];
    columnWidths.value = {};
    hasCustomColumnPreference.value = false;
    return;
  }
  const saved = readPersonalTablePreferences(storage, storageKey, configurableSettlementColumnKeys);
  visibleSettlementColumnKeys.value = saved.visibleColumnKeys.includes("settlementNo")
    ? saved.visibleColumnKeys
    : ["settlementNo", ...saved.visibleColumnKeys];
  columnOrder.value = saved.columnOrder;
  columnWidths.value = saved.columnWidths;
  hasCustomColumnPreference.value = true;
}

function saveSettlementColumnPreferences() {
  const storageKey = settlementPreferenceStorageKey.value;
  if (!storageKey) return;
  writePersonalTablePreferences(getPreferenceStorage(), storageKey, {
    query: "",
    visibleColumnKeys: visibleSettlementColumnKeys.value,
    columnOrder: columnOrder.value,
    columnWidths: columnWidths.value,
    knownColumnKeys: configurableSettlementColumnKeys
  });
}

function getPreferenceStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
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
    const queryFilters = {
      ...(settlementFilters.keyword.trim() ? { keyword: settlementFilters.keyword.trim() } : {}),
      ...(settlementFilters.projectId ? { projectId: settlementFilters.projectId } : {}),
      ...(settlementFilters.status ? { status: settlementFilters.status } : {}),
      ...(settlementFilters.archiveStatus
        ? { archiveStatus: settlementFilters.archiveStatus }
        : {})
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
    if (typeof route.query.project === "string" && route.query.project.trim()) {
      const legacyValue = route.query.project.trim();
      const matched = projectOptions.value.find(
        (project) => project.id === legacyValue || project.name === legacyValue
      );
      if (matched && settlementFilters.projectId !== matched.id) {
        settlementFilters.projectId = matched.id;
        lifecycleMeta.value.page = 1;
        void loadSettlementLedger();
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
    if (activeView.value === "effective") {
      const exportQuery = {
        ...(settlementFilters.projectId ? { projectId: settlementFilters.projectId } : {}),
        ...(settlementFilters.keyword.trim()
          ? { keyword: settlementFilters.keyword.trim() }
          : {})
      };
      const page = await fetchSignedSettlementLedger({
        ...exportQuery,
        page: 1,
        pageSize: 1
      });
      await downloadSignedSettlementLedgerExport(exportQuery);
      const checkedRows = page.summary.knownAmountRows + page.summary.unknownAmountRows;
      toastSuccess(`已导出 ${checkedRows} 笔已复核结算，内容仅包含当前账号可见范围。`);
    } else {
      await downloadSettlementLedgerExport();
      toastSuccess("结算台账已导出，内容仅包含当前账号可见范围。");
    }
  } catch (error) {
    toastError(formatUnknownApiError(error, "结算台账导出失败，请检查网络与权限后重试。"));
  } finally {
    exportLoading.value = false;
  }
}

function statusTagTheme(tone: SettlementTone) {
  return tone;
}

watch(() => route.query.project, applyLegacyRouteProjectFilter, { immediate: true });
watch(settlementPreferenceStorageKey, loadSettlementColumnPreferences, { immediate: true });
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

.settlement-advanced-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 180px;
}

.settlement-advanced-field__label {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.settlement-column-popup {
  width: min(460px, 88vw);
  max-height: 70vh;
  overflow-y: auto;
  padding: var(--jg-space-md);
}

.settlement-column-popup__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  margin-bottom: var(--jg-space-xs);
}

.settlement-column-popup__bar strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.settlement-cell-ellipsis {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}

.settlement-tabular {
  font-variant-numeric: tabular-nums;
}

.settlement-empty-wrap {
  padding: var(--jg-space-xl) var(--jg-space-lg);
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

@media (max-width: 767px) {
  .settlement-filter-select--project,
  .settlement-filter-select--status,
  .settlement-advanced-field {
    width: 100%;
    flex: 1 1 100%;
  }
}
</style>
