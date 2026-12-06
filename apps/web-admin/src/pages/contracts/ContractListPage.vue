<template>
  <section class="contract-list-page">
    <BusinessPageHeader
      :title="formalLedgerOnly ? '合同台账' : '合同工作台'"
      :description="formalLedgerOnly
        ? '查询已归档生效或保留的正式合同记录。'
        : undefined"
    >
      <template #actions>
        <t-button
          v-if="!formalLedgerOnly && canReadTakeovers"
          variant="outline"
          @click="goContractTakeover"
        >
          历史合同接管
        </t-button>
        <t-button
          v-if="!formalLedgerOnly && canManageContracts"
          theme="primary"
          @click="goNewContract"
        >
          新建合同
        </t-button>
      </template>
    </BusinessPageHeader>

    <t-tabs
      v-if="!formalLedgerOnly"
      v-model="activeTab"
      class="contract-tabs"
    >
      <t-tab-panel
        value="formal_ledger"
        :label="`正式台账 ${lifecycleSummary.formal_ledger}`"
      />
      <t-tab-panel
        v-if="canManageContracts"
        value="my_drafts"
        :label="`我的草稿 ${lifecycleSummary.my_drafts}`"
      />
      <t-tab-panel
        value="returned_for_revision"
        :label="`退回待修改 ${lifecycleSummary.returned_for_revision}`"
      />
      <t-tab-panel
        value="ended"
        :label="`已结束 ${lifecycleSummary.ended}`"
      />
    </t-tabs>

    <template v-if="isLedgerView">
      <BusinessStatusSummary
        v-if="noticeMessage"
        :items="summaryValues"
        appearance="metrics"
      />

      <ContractEndedRetentionPanel
        v-if="activeTab === 'ended' && canManageEndedRetention"
      />

      <JgFilterBar v-if="formalLedgerOnly" title="合同台账筛选">
        <template #actions>
          <t-button
            variant="outline"
            size="small"
            :aria-expanded="showFilters"
            @click="showFilters = !showFilters"
          >
            {{ showFilters ? "收起筛选" : "筛选" }}
          </t-button>
          <t-button v-if="canExportLedger" variant="outline" size="small" :disabled="ledgerLoading || Boolean(noticeMessage)"
            :loading="exportLoading" @click="exportContractLedger">
            导出当前筛选
          </t-button>
          <t-button variant="text" size="small" @click="showColumnSettings = !showColumnSettings">
            {{ showColumnSettings ? "收起列设置" : "列设置" }}
          </t-button>
          <t-button size="small" :loading="ledgerLoading" @click="applyFormalFilters">查询</t-button>
        </template>

        <label class="filter-field filter-field--keyword">
          <span>关键词</span>
          <t-input v-model="formalFilters.keyword" placeholder="合同编号、名称或业务双方"
            clearable @enter="applyFormalFilters" />
        </label>
        <label :class="['filter-field', { 'jg-desktop-record-list': !showFilters }]">
          <span>项目</span>
          <t-select v-model="formalFilters.projectId" :options="formalProjectOptions" clearable />
        </label>
        <label v-show="showFilters" class="filter-field">
          <span>开始日期</span>
          <t-date-picker v-model="formalFilters.dateFrom" value-type="YYYY-MM-DD" clearable />
        </label>
        <label v-show="showFilters" class="filter-field">
          <span>结束日期</span>
          <t-date-picker v-model="formalFilters.dateTo" value-type="YYYY-MM-DD" clearable />
        </label>
        <label v-show="showFilters" class="filter-field">
          <span>状态</span>
          <t-input v-model="formalFilters.status" placeholder="输入合同状态" clearable @enter="applyFormalFilters" />
        </label>
        <label v-show="showFilters" class="filter-field">
          <span>排序</span>
          <t-select v-model="formalFilters.sort" :options="formalSortOptions" />
        </label>
      </JgFilterBar>

      <JgFilterBar
        v-else
        title="合同台账筛选"
      >
        <template #actions>
          <t-button
            variant="outline"
            size="small"
            :aria-expanded="showFilters"
            @click="showFilters = !showFilters"
          >
            {{ showFilters ? "收起筛选" : "筛选" }}
          </t-button>
          <t-button
            v-if="canExportLedger"
            size="small"
            variant="outline"
            :loading="exportLoading"
            @click="exportContractLedger"
          >
            导出可见台账
          </t-button>
          <t-button
            size="small"
            variant="text"
            @click="showColumnSettings = !showColumnSettings"
          >
            {{ showColumnSettings ? "收起列设置" : "列设置" }}
          </t-button>
          <t-button
            v-show="showFilters"
            size="small"
            variant="text"
            @click="resetContractFilters"
          >
            重置筛选
          </t-button>
          <t-button
            v-show="showFilters"
            size="small"
            variant="outline"
            :loading="ledgerLoading"
            @click="loadContractLedger"
          >
            刷新数据
          </t-button>
        </template>

        <label
          v-for="field in contractFilterFields"
          v-show="showFilters || field.key === 'project' || field.type === 'keyword'"
          :key="field.key"
          :class="['filter-field', {
            'filter-field--keyword': field.type === 'keyword',
            'jg-desktop-record-list': field.key === 'project' && !showFilters
          }]"
        >
          <span>{{ field.label }}</span>
          <t-input
            v-if="field.type === 'keyword'"
            v-model="contractFilters[field.key]"
            :placeholder="field.placeholder"
            size="small"
            clearable
          />
          <t-select
            v-else
            v-model="contractFilters[field.key]"
            :options="optionsForFilter(field.key)"
            size="small"
          />
        </label>
      </JgFilterBar>

      <section
        v-if="showColumnSettings"
        class="column-settings"
        aria-label="合同台账列设置"
      >
        <strong>显示列</strong>
        <t-checkbox
          v-for="option in contractColumnOptions"
          :key="option.key"
          :checked="visibleContractColumnKeys.includes(option.key)"
          @change="toggleContractColumn(option.key)"
        >
          {{ option.title }}
        </t-checkbox>
      </section>

    </template>

    <section class="data-section" aria-labelledby="contract-ledger-title">
      <header class="data-heading">
        <div>
          <h2 id="contract-ledger-title">{{ formalLedgerOnly ? "合同记录" : activeLifecycleTitle }}</h2>
          <p v-if="!isLedgerView">{{ activeLifecycleDescription }}</p>
        </div>
        <span>{{ noticeMessage ? "当前记录暂不可用" : `当前显示 ${displayedRows.length} 条` }}</span>
      </header>

      <BusinessFeedback
        v-if="noticeMessage"
        class="data-feedback"
        state="error"
        :title="isLedgerView ? '合同记录暂时无法读取' : '合同草稿暂时无法读取'"
        :description="noticeMessage"
        action-label="重新加载"
        @action="loadContractLifecycleLedger"
      />

      <div v-if="!compactRecords" class="jg-table-region jg-table-region--wide">
        <t-table
          v-if="!noticeMessage && (ledgerLoading || displayedRows.length)"
          row-key="id"
          size="small"
          table-layout="fixed"
          :columns="visibleContractLedgerColumns"
          :data="displayedRows"
          :loading="ledgerLoading"
        >
          <template #currentNode="{ row }">
            <t-tag size="small" :theme="statusTagTheme(row.nodeTone)" variant="light">
              {{ row.currentNode }}
            </t-tag>
          </template>
          <template #returnReason="{ row }">
            {{ row.abandonReason || row.returnReason }}
          </template>
          <template #operation="{ row }">
            <div class="record-actions">
              <t-link theme="primary" @click="openRecord(row)">{{ recordActionLabel(row) }}</t-link>
              <t-link
                v-if="canOpenSignedChange(row)"
                theme="primary"
                @click="openDetail(row.id, undefined, true)"
              >
                补充/变更
              </t-link>
            </div>
          </template>
        </t-table>
      </div>

      <ul
        v-if="compactRecords && !noticeMessage && displayedRows.length"
        class="record-list"
        :aria-busy="ledgerLoading"
        aria-label="合同记录"
        role="list"
      >
        <li v-for="row in displayedRows" :key="row.id" class="contract-record">
          <div class="record-summary">
            <div>
              <strong>{{ formalLedgerOnly ? row.contractNo : row.name }}</strong>
              <span class="record-secondary">{{ formalLedgerOnly ? row.name : row.contractNo }}</span>
              <span v-if="visibleContractColumnKeys.includes('project') && row.project" class="record-secondary">
                项目 {{ row.project }}
              </span>
              <span v-if="visibleContractColumnKeys.includes('counterparty') && row.counterparty" class="record-secondary">
                相对方 {{ row.counterparty }}
              </span>
            </div>
            <dl class="record-amount-status">
              <div v-if="isLedgerView && visibleContractColumnKeys.includes('amount')">
                <dt>金额/控制金额</dt>
                <dd>{{ row.amount }}</dd>
              </div>
              <div v-if="visibleContractColumnKeys.includes('currentNode')">
                <dt>当前节点</dt>
                <dd><t-tag size="small" :theme="statusTagTheme(row.nodeTone)" variant="light">{{ row.currentNode }}</t-tag></dd>
              </div>
            </dl>
          </div>
          <details v-if="mobileDetailColumns.length" class="record-details">
            <summary>更多合同字段</summary>
            <dl>
              <div v-for="column in mobileDetailColumns" :key="column.key">
                <dt>{{ column.title }}</dt>
                <dd>{{ (column.key === 'returnReason' ? row.abandonReason || row.returnReason : row[column.key]) || "—" }}</dd>
              </div>
            </dl>
          </details>
          <div class="record-actions">
            <t-button size="small" variant="text" theme="primary" @click="openRecord(row)">
              {{ recordActionLabel(row) }}
            </t-button>
            <t-button
              v-if="canOpenSignedChange(row)"
              size="small"
              variant="text"
              theme="primary"
              @click="openDetail(row.id, undefined, true)"
            >
              补充/变更
            </t-button>
          </div>
        </li>
      </ul>

      <t-loading v-if="compactRecords && ledgerLoading && !displayedRows.length" class="data-feedback" text="正在读取合同记录" />

      <t-pagination
        v-if="!noticeMessage && lifecycleMeta.total > lifecycleMeta.pageSize"
        :current="lifecycleMeta.page"
        :page-size="lifecycleMeta.pageSize"
        :total="lifecycleMeta.total"
        @current-change="changeLifecyclePage"
      />

      <EmptyBusinessState
        v-if="!noticeMessage && !ledgerLoading && !displayedRows.length"
        :title="isLedgerView ? '当前条件下暂无合同记录' : `${activeLifecycleTitle}暂无记录`"
        description="可以调整筛选条件，或刷新后再次查看。"
      />

      <footer v-if="isLedgerView" class="data-footer">
        <span>数据范围</span>
        <p>
          {{ noticeMessage
            ? "数据成功加载后，将在此说明本次展示范围。"
            : contractPaginationBlockReason }}
        </p>
      </footer>
    </section>

    <ContractRelationshipLedger v-if="!formalLedgerOnly" initial-section="contracts" />
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import ContractRelationshipLedger from "../../components/ContractRelationshipLedger.vue";
import { MessagePlugin } from "tdesign-vue-next";
import type { DraftLedgerView } from "@jiangkong/shared-domain";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  downloadContractLedgerExport,
  fetchContractLifecycleLedger,
  fetchProjects,
  type ContractLifecycleLedgerRow
} from "../../api/core-flow-read.api";
import {
  normalizeVisibleColumnKeys,
  readPersonalTablePreferences,
  writePersonalTablePreferences
} from "../../app/personal-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import JgFilterBar from "../../components/JgFilterBar.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import ContractEndedRetentionPanel from "./components/ContractEndedRetentionPanel.vue";
import {
  canExportContractSettlementLedger,
  canManageContractRecords,
  canReadHistoricalContractTakeovers
} from "../business-readonly-access";
import type {
  ContractFilterKey,
  ContractLedgerRow,
  ContractStatusTone
} from "./contract-list.config";
import {
  contractFilterFields,
  contractLedgerColumns,
  contractLedgerFilterOptions,
  contractWorkbenchRouteContractId,
  historicalTakeoverOperationLabel,
  historicalTakeoverRouteForContractLedgerRow,
  isHistoricalTakeoverLedgerRow,
  contractPaginationBlockReason,
  contractSummaryItems,
  emptyContractLedgerFilters,
  filterContractLedgerRows
} from "./contract-list.config";
const props = defineProps<{ formalLedgerOnly?: boolean }>();
const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const roleKeys = computed(() => auth.user?.roleKeys ?? []);
const canManageContracts = computed(() => canManageContractRecords(roleKeys.value));
const canManageEndedRetention = computed(() => roleKeys.value.includes("contract_director"));
const canReadTakeovers = computed(() =>
  canReadHistoricalContractTakeovers(roleKeys.value)
);
const canExportLedger = computed(() =>
  canExportContractSettlementLedger(roleKeys.value)
);
const noticeMessage = ref("");
const lifecycleViews = new Set<DraftLedgerView>([
  "formal_ledger", "my_drafts", "returned_for_revision", "ended"
]);
const LEGACY_WORKBENCH_VIEW_MAP: Record<string, DraftLedgerView> = {
  pending_action: "returned_for_revision",
  in_approval: "formal_ledger",
  pending_seal: "formal_ledger",
  pending_archive: "formal_ledger",
  effective: "formal_ledger",
  all: "formal_ledger"
};
function routeLifecycleView(value: unknown): DraftLedgerView {
  if (props.formalLedgerOnly) return "formal_ledger";
  const requested = typeof value === "string"
    ? (lifecycleViews.has(value as DraftLedgerView)
      ? value as DraftLedgerView
      : LEGACY_WORKBENCH_VIEW_MAP[value] ?? "formal_ledger")
    : "formal_ledger";
  return !canManageContracts.value && requested === "my_drafts"
    ? "formal_ledger"
    : requested;
}
const activeTab = ref<DraftLedgerView>(routeLifecycleView(route.query.view));
const contractLedgerRows = ref<Array<ContractLedgerRow & ContractLifecycleLedgerRow>>([]);
const contractFilters = reactive(emptyContractLedgerFilters());
const formalFilters = reactive({ projectId: "", dateFrom: "", dateTo: "", status: "", keyword: "", sort: "" });
const formalSortOptions = [
  { label: "最近更新优先", value: "" },
  { label: "合同编号顺序", value: "contractNo:asc" },
  { label: "项目顺序", value: "project:asc" },
  { label: "金额从高到低", value: "amountYuan:desc" },
  { label: "金额从低到高", value: "amountYuan:asc" }
];
const formalApplied = ref({ ...formalFilters });
const formalProjectOptions = ref<Array<{ label: string; value: string }>>([]);
const ledgerLoading = ref(false);
const exportLoading = ref(false);
const showColumnSettings = ref(false);
const showFilters = ref(false);
const compactRecordQuery = window.matchMedia("(max-width: 720px)");
const compactRecords = ref(compactRecordQuery.matches);
function updateCompactRecords(event: MediaQueryListEvent) {
  compactRecords.value = event.matches;
}
const configurableContractColumnKeys = contractLedgerColumns
  .map((column) => String(column.colKey))
  .filter((key) => key !== "operation");
const visibleContractColumnKeys = ref<string[]>([...configurableContractColumnKeys]);
const lifecycleSummary = ref({
  formal_ledger: 0,
  my_drafts: 0,
  returned_for_revision: 0,
  ended: 0
});
const lifecycleMeta = ref({
  page: 1,
  pageSize: 20,
  total: 0,
  totalPages: 0
});

const summaryValues = computed(() => {
  const values = [
    lifecycleSummary.value.formal_ledger,
    lifecycleSummary.value.my_drafts,
    lifecycleSummary.value.returned_for_revision,
    lifecycleSummary.value.ended
  ];

  return contractSummaryItems.map((item, index) => ({
    ...item,
    value: noticeMessage.value ? "—" : String(values[index] ?? 0)
  }));
});
const filteredContractLedgerRows = computed(() => props.formalLedgerOnly
  ? contractLedgerRows.value
  : filterContractLedgerRows(contractLedgerRows.value, contractFilters)
);
const filterOptions = computed(() => contractLedgerFilterOptions(contractLedgerRows.value));
const contractPreferenceStorageKey = computed(() =>
  auth.user?.id ? `jiangkong:web-admin:contract-ledger:${auth.user.id}` : ""
);
const contractColumnOptions = computed(() =>
  contractLedgerColumns
    .filter((column) => column.colKey !== "operation")
    .map((column) => ({ key: String(column.colKey), title: String(column.title) }))
);
const isLedgerView = computed(() => activeTab.value === "formal_ledger" || activeTab.value === "ended");
const displayedRows = computed(() => isLedgerView.value ? filteredContractLedgerRows.value : contractLedgerRows.value);
const visibleContractLedgerColumns = computed(() => {
  const visible = new Set(visibleContractColumnKeys.value);
  const priority = props.formalLedgerOnly
    ? ["contractNo", "name", "counterparty", "amount"]
    : ["name", "counterparty", "project", "currentNode", "contractNo"];
  const columns = contractLedgerColumns.filter((column) =>
    column.colKey === "operation" || column.colKey === "contractRelationshipLabel" || visible.has(String(column.colKey))
  );
  return [
    ...priority.flatMap((key) => columns.filter((column) => column.colKey === key)),
    ...columns.filter((column) => !priority.includes(String(column.colKey)))
  ];
});
const mobileSummaryColumnKeys = ["name", "contractNo", "project", "counterparty", "currentNode", "operation"];
const mobileDetailColumns = computed(() => visibleContractLedgerColumns.value
  .filter((column) => !mobileSummaryColumnKeys.includes(String(column.colKey)) && (!isLedgerView.value || column.colKey !== "amount"))
  .map((column) => ({ key: column.colKey as keyof ContractLedgerRow, title: String(column.title) }))
);

const activeLifecycleTitle = computed(() => ({
  formal_ledger: "正式台账",
  my_drafts: "我的草稿",
  returned_for_revision: "退回待修改",
  ended: "已结束"
})[activeTab.value]);
const activeLifecycleDescription = computed(() => ({
  formal_ledger: "只展示已归档生效或保留的正式合同记录，不含草稿与已结束申请。",
  my_drafts: "仅显示当前账号可继续办理的合同草稿；合同部主管与超级管理员可查看全部未提交草稿。",
  returned_for_revision: "只显示退回给当前账号修改的合同草稿，可继续办理或放弃申请。",
  ended: "展示已放弃或最终驳回的合同申请记录；仅保留查看详情能力。"
})[activeTab.value]);

function optionsForFilter(key: ContractFilterKey) {
  if (key === "keyword") return [];
  return filterOptions.value[key];
}

let ledgerRequestId = 0;
async function loadContractLifecycleLedger() {
  const requestId = ++ledgerRequestId;
  const formal = props.formalLedgerOnly ? formalApplied.value : undefined;
  ledgerLoading.value = true;
  noticeMessage.value = "";
  try {
    const result = await fetchContractLifecycleLedger(
      activeTab.value,
      lifecycleMeta.value.page,
      lifecycleMeta.value.pageSize,
      formal
    );
    if (requestId !== ledgerRequestId) return;
    contractLedgerRows.value = result.rows;
    lifecycleSummary.value = result.summary;
    lifecycleMeta.value = result.meta;
  } catch (error) {
    if (requestId !== ledgerRequestId) return;
    const reason = formatUnknownApiError(error, "未知错误");
    noticeMessage.value = `合同记录读取失败：${reason}。这不代表当前没有合同记录；本页统计与台账暂不可用于判断，请检查网络与权限后重试。`;
  } finally {
    if (requestId === ledgerRequestId) ledgerLoading.value = false;
  }
}

function applyFormalFilters() {
  formalApplied.value = { ...formalFilters, keyword: formalFilters.keyword.trim(), status: formalFilters.status.trim() };
  lifecycleMeta.value.page = 1;
  void loadContractLifecycleLedger();
}

const loadContractLedger = loadContractLifecycleLedger;

function changeLifecyclePage(page: number) {
  lifecycleMeta.value.page = page;
  void loadContractLifecycleLedger();
}

async function exportContractLedger() {
  exportLoading.value = true;
  try {
    const projectId = contractLedgerRows.value.find(
      (row) => row.project === contractFilters.project
    )?.projectId;
    await downloadContractLedgerExport({
      ...(props.formalLedgerOnly
        ? { ...formalApplied.value, scope: "formal_ledger" as const }
        : {
            ...(projectId ? { projectId } : {}),
            ...(contractFilters.keyword ? { keyword: contractFilters.keyword } : {}),
            ...(contractFilters.contractStatus ? { status: contractFilters.contractStatus } : {})
          }),
      columns: visibleContractColumnKeys.value.filter((key) => key !== "operation")
    });
    await MessagePlugin.success(
      "合同台账已按当前筛选与显示列导出，内容仅包含当前账号可见范围。"
    );
  } catch (error) {
    await MessagePlugin.error(
      formatUnknownApiError(error, "合同台账导出失败，请检查网络与权限后重试。")
    );
  } finally {
    exportLoading.value = false;
  }
}

function applyRouteProjectFilter(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return;
  contractFilters.project = value.trim();
  activeTab.value = "formal_ledger";
}

function goContractTakeover() {
  void router.push("/历史合同接管");
}

function goNewContract() {
  void router.push("/合同工作台/新建");
}

function recordActionLabel(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  if (!isLedgerView.value) {
    return activeTab.value === "my_drafts"
      ? (canDeleteDraftFromLedger(row) ? "进入工作台删除草稿" : "进入工作台")
      : "继续办理";
  }
  return !props.formalLedgerOnly && isHistoricalTakeoverLedgerRow(row)
    ? historicalTakeoverLedgerOperationLabel(row)
    : "查看详情";
}

function openRecord(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  if (!isLedgerView.value) return openLifecycleRow(row);
  if (!props.formalLedgerOnly && isHistoricalTakeoverLedgerRow(row)) return openHistoricalTakeoverRow(row);
  openDetail(row.id, activeTab.value === "ended" ? row.contractVersionId : undefined);
}

function canOpenSignedChange(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  return !props.formalLedgerOnly && activeTab.value === "formal_ledger" && canManageContracts.value && !isHistoricalTakeoverLedgerRow(row);
}

function openDetail(contractId: string, versionId?: string, signedChange = false) {
  void router.push({
    path: `/合同管理/${contractId}`,
    query: signedChange ? { signedChange: "1" } : versionId ? { versionId } : undefined
  });
}

function openLifecycleRow(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  void router.push({
    path: `/合同工作台/${encodeURIComponent(contractWorkbenchRouteContractId(row))}`,
    query: row.contractVersionId ? { versionId: row.contractVersionId } : undefined
  });
}

function historicalTakeoverLedgerOperationLabel(
  row: ContractLedgerRow & ContractLifecycleLedgerRow
) {
  return canReadTakeovers.value && row.takeoverReadable !== false
    ? historicalTakeoverOperationLabel(row)
    : "查看详情";
}

async function openHistoricalTakeoverRow(
  row: ContractLedgerRow & ContractLifecycleLedgerRow
) {
  if (
    !canReadTakeovers.value ||
    row.takeoverReadable === false ||
    row.takeoverStatus === "abandoned"
  ) {
    openDetail(row.id);
    return;
  }
  const target = historicalTakeoverRouteForContractLedgerRow(row);
  if (!target) {
    await MessagePlugin.error(
      "历史接管关联未完整读取，已停止进入普通合同工作台，请刷新后重试或联系管理员。"
    );
    return;
  }
  await router.push(target);
}

function canDeleteDraftFromLedger(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  return activeTab.value === "my_drafts" &&
    row.lifecycleKind === "pristine_draft" &&
    row.status === "draft" &&
    row.workbenchEditable === true &&
    Boolean(row.contractVersionId) &&
    Number.isInteger(row.draftRevision);
}

function resetContractFilters() {
  Object.assign(contractFilters, emptyContractLedgerFilters());
}

function toggleContractColumn(key: string) {
  const next = visibleContractColumnKeys.value.includes(key)
    ? visibleContractColumnKeys.value.filter((item) => item !== key)
    : [...visibleContractColumnKeys.value, key];
  visibleContractColumnKeys.value = normalizeVisibleColumnKeys(next, configurableContractColumnKeys);
  saveContractColumnPreferences();
}

function loadContractColumnPreferences() {
  const storageKey = contractPreferenceStorageKey.value;
  if (!storageKey) {
    visibleContractColumnKeys.value = [...configurableContractColumnKeys];
    return;
  }
  visibleContractColumnKeys.value = readPersonalTablePreferences(
    getPreferenceStorage(),
    storageKey,
    configurableContractColumnKeys
  ).visibleColumnKeys;
}

function saveContractColumnPreferences() {
  const storageKey = contractPreferenceStorageKey.value;
  if (!storageKey) return;
  writePersonalTablePreferences(getPreferenceStorage(), storageKey, {
    query: "",
    visibleColumnKeys: visibleContractColumnKeys.value
  });
}

function getPreferenceStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function statusTagTheme(tone: ContractStatusTone) {
  return tone;
}

async function loadFormalProjects() {
  try {
    formalProjectOptions.value = (await fetchProjects()).map((project) => ({ label: project.name, value: project.id }));
  } catch (error) {
    if (props.formalLedgerOnly) MessagePlugin.error(formatUnknownApiError(error, "读取授权项目失败"));
  }
}

watch(() => route.query.project, applyRouteProjectFilter, { immediate: true });
watch([() => props.formalLedgerOnly, () => route.query.view], ([formal, value], [previousFormal]) => {
  const next = routeLifecycleView(value);
  if (activeTab.value !== next) {
    activeTab.value = next;
  } else if (formal !== previousFormal) {
    lifecycleMeta.value.page = 1;
    void loadContractLedger();
  }
  if (formal && !previousFormal) void loadFormalProjects();
});
watch(contractPreferenceStorageKey, loadContractColumnPreferences, { immediate: true });
watch(activeTab, (tab) => {
  lifecycleMeta.value.page = 1;
  void loadContractLifecycleLedger();
  if (!props.formalLedgerOnly && route.query.view !== tab) {
    void router.replace({ query: { ...route.query, view: tab } });
  }
});
watch(canManageContracts, (allowed) => {
  if (allowed || activeTab.value !== "my_drafts") return;
  activeTab.value = "formal_ledger";
});

onMounted(() => {
  compactRecordQuery.addEventListener("change", updateCompactRecords);
  if (!props.formalLedgerOnly && route.query.view !== activeTab.value) {
    void router.replace({ query: { ...route.query, view: activeTab.value } });
  }
  void loadContractLedger();
  if (props.formalLedgerOnly) void loadFormalProjects();
});
onBeforeUnmount(() => compactRecordQuery.removeEventListener("change", updateCompactRecords));
</script>

<style scoped>
.contract-list-page {
  display: grid;
  gap: var(--jg-space-lg);
  min-width: 0;
  color: var(--jg-color-text-primary);
}

.contract-tabs {
  min-width: 0;
}

.filter-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: var(--jg-layout-summary-item-min-width);
}

.filter-field--keyword {
  min-width: min(100%, var(--jg-layout-template-card-min-width));
  flex: 1;
}

.filter-field > span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.column-settings {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.column-settings strong {
  font-size: var(--jg-font-size-body);
}

.data-section {
  min-width: 0;
  overflow: hidden;
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.data-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.data-heading h2,
.data-heading p,
.data-footer p {
  margin: 0;
}

.data-heading h2 {
  font-size: var(--jg-font-size-section-title);
  line-height: var(--jg-line-height-title);
}

.data-heading p,
.data-heading > span,
.data-footer {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.data-heading p {
  margin-top: var(--jg-space-xs);
}

.data-feedback {
  margin: var(--jg-space-md) var(--jg-space-lg);
}

.data-section :deep(.t-table__content) {
  overflow-x: auto;
}

.data-section :deep(.t-table th) {
  height: var(--jg-layout-table-row-height);
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-table-secondary);
}

.data-section :deep(.t-table td) {
  height: var(--jg-layout-table-row-height);
  font-size: var(--jg-font-size-table-secondary);
}

.data-section :deep(.t-empty) {
  padding: var(--jg-space-xxl);
}

.record-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.contract-record {
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  overflow-wrap: anywhere;
}

.contract-record:last-child {
  border-bottom: 0;
}

.record-summary {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: var(--jg-space-md);
}

.record-secondary {
  display: block;
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.record-summary dl,
.record-details dl,
.record-summary dd,
.record-details dd {
  margin: 0;
}

.record-summary dt,
.record-details dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.record-amount-status {
  display: grid;
  gap: var(--jg-space-xs);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.record-details {
  margin-top: var(--jg-space-sm);
}

.record-details summary {
  color: var(--jg-color-text-secondary);
  cursor: pointer;
}

.record-details dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  padding-block: var(--jg-space-sm);
}

.record-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.contract-record .record-actions {
  justify-content: flex-end;
}

.record-details summary {
  align-content: center;
  min-height: 44px;
}

.data-footer {
  display: flex;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.data-footer span {
  flex: 0 0 auto;
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-semibold);
}

:deep(.t-button:focus-visible),
:deep(.t-link:focus-visible),
:deep(.t-input:focus-within),
:deep(.t-select-input:focus-within) {
  outline: 2px solid var(--jg-color-focus-outline);
  outline-offset: 2px;
}

@media (max-width: 720px) {
  .filter-field {
    flex: 1 1 100%;
    min-width: 0;
  }

  .data-heading,
  .data-footer {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
