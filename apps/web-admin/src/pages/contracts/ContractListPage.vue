<template>
  <section class="contract-list-page jg-responsive-ledger">
    <BusinessPageHeader :title="formalLedgerOnly ? '合同台账' : '合同工作台'">
      <template #actions>
        <div
          v-if="!formalLedgerOnly && canManageContracts"
          class="contract-header-actions"
        >
          <t-dropdown
            :options="newContractDropdownOptions"
            trigger="click"
            @click="handleNewContractOption"
          >
            <t-button
              theme="primary"
              size="small"
            >
              新建合同（送审）
            </t-button>
          </t-dropdown>
          <t-dropdown
            :options="signedRecordDropdownOptions"
            trigger="click"
            @click="handleSignedRecordOption"
          >
            <t-button
              variant="outline"
              size="small"
            >
              已签合同补录
            </t-button>
          </t-dropdown>
          <t-dropdown
            :options="takeoverDropdownOptions"
            trigger="click"
            @click="handleTakeoverOption"
          >
            <t-button
              variant="outline"
              size="small"
            >
              历史合同接管
            </t-button>
          </t-dropdown>
        </div>
      </template>
    </BusinessPageHeader>

    <FullContractLedgerPanel
      v-if="showFullFormalLedger"
      :can-export-ledger="canExportLedger"
    />

    <ContractWorkbenchClassificationHub
      v-if="!formalLedgerOnly"
      v-model:selected-category="selectedCategory"
      :inside-count="lifecycleSummary.formal_ledger"
      :can-manage-contracts="canManageContracts"
      @quick-record="openQuickRecordPicker"
    />

    <section
      v-if="!showFullFormalLedger && (formalLedgerOnly || selectedCategory === 'all' || selectedCategory === 'inside')"
      class="data-section jg-ledger-card"
      aria-labelledby="contract-ledger-title"
      :aria-description="activeLifecycleDescription || undefined"
    >
      <div class="jg-ledger-card__tabs contract-card-tabs">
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
        <h2
          id="contract-ledger-title"
          :class="{ 'sr-only': !formalLedgerOnly }"
        >
          {{ formalLedgerOnly ? "合同记录" : activeLifecycleTitle }}
        </h2>
        <span class="contract-card-count">
          {{ noticeMessage ? "当前记录暂不可用" : `当前显示 ${displayedRows.length} 条` }}
        </span>
      </div>

      <template v-if="isLedgerView">
        <div
          v-if="noticeMessage"
          class="contract-inline-banner"
        >
          <BusinessStatusSummary
            :items="summaryValues"
            appearance="metrics"
          />
        </div>

        <div
          v-if="activeTab === 'ended' && canManageEndedRetention"
          class="contract-inline-banner"
        >
          <ContractEndedRetentionPanel />
        </div>

        <JgFilterBar
          v-if="formalLedgerOnly"
          title="合同台账筛选"
          filter-mode="server"
          embedded
        >
          <template #actions>
            <t-button
              variant="outline"
              size="small"
              :aria-expanded="showFilters"
              @click="showFilters = !showFilters"
            >
              {{ showFilters ? "收起筛选" : "更多筛选" }}
            </t-button>
            <t-button
              v-if="canExportLedger"
              variant="outline"
              size="small"
              :disabled="ledgerLoading || Boolean(noticeMessage)"
              :loading="exportLoading"
              @click="exportContractLedger"
            >
              导出当前筛选
            </t-button>
            <t-button
              class="jg-desktop-record-list"
              variant="text"
              size="small"
              @click="showColumnSettings = !showColumnSettings"
            >
              {{ showColumnSettings ? "收起列设置" : "列设置" }}
            </t-button>
            <t-button
              theme="primary"
              variant="outline"
              size="small"
              :loading="ledgerLoading"
              @click="applyFormalFilters"
            >
              查询
            </t-button>
          </template>

          <label class="filter-field filter-field--keyword">
            <span class="sr-only">关键词</span>
            <t-input
              v-model="formalFilters.keyword"
              placeholder="搜索合同编号、名称或业务双方"
              clearable
              @enter="applyFormalFilters"
            />
          </label>
          <label :class="['filter-field', { 'jg-desktop-record-list': !showFilters }]">
            <span class="sr-only">项目</span>
            <t-select
              v-model="formalFilters.projectId"
              :options="formalProjectOptions"
              placeholder="全部项目"
              clearable
            />
          </label>
          <label
            v-show="showFilters"
            class="filter-field"
          >
            <span>开始日期</span>
            <t-date-picker
              v-model="formalFilters.dateFrom"
              value-type="YYYY-MM-DD"
              clearable
            />
          </label>
          <label
            v-show="showFilters"
            class="filter-field"
          >
            <span>结束日期</span>
            <t-date-picker
              v-model="formalFilters.dateTo"
              value-type="YYYY-MM-DD"
              clearable
            />
          </label>
          <label
            v-show="showFilters"
            class="filter-field"
          >
            <span>状态</span>
            <t-input
              v-model="formalFilters.status"
              placeholder="输入合同状态"
              clearable
              @enter="applyFormalFilters"
            />
          </label>
          <label
            v-show="showFilters"
            class="filter-field"
          >
            <span>排序</span>
            <t-select
              v-model="formalFilters.sort"
              :options="formalSortOptions"
            />
          </label>
        </JgFilterBar>

        <JgFilterBar
          v-else
          title="合同台账筛选"
          filter-mode="client-all"
          embedded
        >
          <template #actions>
            <t-button
              variant="outline"
              size="small"
              :aria-expanded="showFilters"
              @click="showFilters = !showFilters"
            >
              {{ showFilters ? "收起筛选" : "更多筛选" }}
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
              class="jg-desktop-record-list"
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
            <span :class="{ 'sr-only': !showFilters }">{{ field.label }}</span>
            <t-input
              v-if="field.type === 'keyword'"
              v-model="contractFilters[field.key]"
              :placeholder="field.placeholder"
              clearable
            />
            <t-select
              v-else
              v-model="contractFilters[field.key]"
              :options="optionsForFilter(field.key)"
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

      <BusinessFeedback
        v-if="noticeMessage"
        class="data-feedback"
        state="error"
        :title="isLedgerView ? '合同记录暂时无法读取' : '合同草稿暂时无法读取'"
        :description="noticeMessage"
        action-label="重新加载"
        @action="loadContractLifecycleLedger"
      />

      <div v-if="!compactRecords" class="jg-table-region jg-table-region--wide jg-ledger-card__table">
        <t-table
          v-if="!noticeMessage && (ledgerLoading || displayedRows.length)"
          row-key="id"
          size="small"
          table-layout="fixed"
          :columns="visibleContractLedgerColumns"
          :data="displayedRows"
          :foot-data="contractPageFootData"
          :header-affixed-top="LEDGER_STICKY_HEADER_AFFIX"
          :loading="ledgerLoading"
        >
          <template #contractNo="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="recordRouteLocation(row)"
              :label="row.contractNo"
              mono
            />
          </template>
          <template #partyA="{ row }">
            {{ row.partyA || row.signingParty || "待确定" }}
          </template>
          <template #partyB="{ row }">
            {{ row.partyB || row.counterparty || "待确定" }}
          </template>
          <template #initiatorName="{ row }">
            {{ row.initiatorName || "—" }}
          </template>
          <template #amount="{ row }">
            <strong class="contract-amount jg-money">{{ row.amount }}</strong>
          </template>
          <template #version="{ row }">
            {{ formatContractVersionLabel(row.version) }}
          </template>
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
              <JgBusinessRecordLink
                v-if="recordRouteLocation(row)"
                :to="recordRouteLocation(row)"
                :label="recordActionLabel(row)"
                :new-tab="true"
              />
              <t-link
                v-else
                theme="primary"
                @click="openRecord(row)"
              >
                {{ recordActionLabel(row) }}
              </t-link>
              <JgBusinessRecordLink
                v-if="canInitiatePayment(row)"
                :to="paymentWorkbenchRouteLocation(row)"
                label="发起付款"
              />
              <JgBusinessRecordLink
                v-if="canOpenSignedChange(row)"
                business-type="contract"
                :record-id="row.id"
                :route-context="{ signedChange: true }"
                label="补充/变更"
                :new-tab="true"
              />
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
              <span v-if="visibleContractColumnKeys.includes('partyA') && (row.partyA || row.signingParty)" class="record-secondary">
                甲方 {{ row.partyA || row.signingParty }}
              </span>
              <span v-if="visibleContractColumnKeys.includes('partyB') && (row.partyB || row.counterparty)" class="record-secondary">
                乙方 {{ row.partyB || row.counterparty }}
              </span>
              <span v-if="visibleContractColumnKeys.includes('initiatorName') && row.initiatorName" class="record-secondary">
                经办人 {{ row.initiatorName }}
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
            <JgBusinessRecordLink
              v-if="recordRouteLocation(row)"
              :to="recordRouteLocation(row)"
              size="small"
              :label="recordActionLabel(row)"
              :new-tab="true"
            />
            <t-button
              v-else
              size="small"
              variant="text"
              theme="primary"
              @click="openRecord(row)"
            >
              {{ recordActionLabel(row) }}
            </t-button>
            <JgBusinessRecordLink
              v-if="canInitiatePayment(row)"
              :to="paymentWorkbenchRouteLocation(row)"
              size="small"
              label="发起付款"
            />
            <JgBusinessRecordLink
              v-if="canOpenSignedChange(row)"
              business-type="contract"
              :record-id="row.id"
              :route-context="{ signedChange: true }"
              size="small"
              label="补充/变更"
              :new-tab="true"
            />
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
        description="可调整筛选条件后再次查看。"
      />
    </section>

    <div
      v-if="!formalLedgerOnly"
      ref="relationshipLedgerAnchor"
    >
      <ContractRelationshipLedger
        v-if="relationshipLedgerMounted"
        initial-section="contracts"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import { MessagePlugin, type DropdownOption } from "tdesign-vue-next";
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  type DraftLedgerView
} from "@jiangkong/shared-domain";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
const ContractRelationshipLedger = defineAsyncComponent(() =>
  import("../../components/ContractRelationshipLedger.vue").then((m) => m.default)
);
import { useRoute, useRouter, type RouteLocationRaw } from "vue-router";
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
import { useCompactViewport } from "../../composables/useCompactViewport";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../components/JgFilterBar.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import {
  LEDGER_STICKY_HEADER_AFFIX,
  formatCentsBigIntYuan,
  sumDisplayAmounts
} from "../../lib/ledger-totals";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import ContractEndedRetentionPanel from "./components/ContractEndedRetentionPanel.vue";
import FullContractLedgerPanel from "./components/FullContractLedgerPanel.vue";
import ContractWorkbenchClassificationHub, {
  type ContractWorkbenchCategory
} from "./components/ContractWorkbenchClassificationHub.vue";
import { formatContractVersionLabel } from "./contract-labels";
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
const fullContractViewRoles = new Set<string>([
  ...CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  ...CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS
]);
const showFullFormalLedger = computed(
  () => Boolean(props.formalLedgerOnly) && roleKeys.value.some((role) => fullContractViewRoles.has(role))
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
const selectedCategory = ref<ContractWorkbenchCategory>("all");
const newContractDropdownOptions: DropdownOption[] = [
  { content: "表内合同（我方公司 ↔ 下游单位）", value: "inside" },
  { content: "表外合同（施工企业 ↔ 下游单位）", value: "outside" },
  { content: "对上合同（施工企业 ↔ 我方公司）", value: "upward" }
];
const signedRecordDropdownOptions: DropdownOption[] = [
  { content: "表外合同补录（施工企业 ↔ 下游单位）", value: "outside" },
  { content: "对上合同补录（施工企业 ↔ 我方公司）", value: "upward" },
  { content: "— 业主总包主合同（不属对上合同）—", value: "group_owner", disabled: true, divider: true },
  { content: "业主主合同登记（业主单位 ↔ 施工企业）", value: "owner" }
];
const takeoverDropdownOptions: DropdownOption[] = [
  { content: "表内历史合同接管（我方公司 ↔ 下游单位）", value: "in_ledger" },
  { content: "表外历史合同接管（施工企业 ↔ 下游单位）", value: "affiliate" },
  { content: "对上历史合同接管（施工企业 ↔ 我方公司）", value: "upward" }
];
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
const compactRecords = useCompactViewport(720);
const configurableContractColumnKeys = contractLedgerColumns
  .map((column) => String(column.colKey))
  .filter((key) => key !== "operation");
const defaultContractColumnKeys = [
  "name",
  "contractNo",
  "project",
  "partyA",
  "partyB",
  "initiatorName",
  "contractRelationshipLabel",
  "amount",
  "version",
  "currentNode",
  "updatedAt"
].filter((key) => configurableContractColumnKeys.includes(key));
const visibleContractColumnKeys = ref<string[]>([...defaultContractColumnKeys]);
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
const contractPageFootData = computed(() => {
  if (!displayedRows.value.length) return [];
  const { totalCents, count } = sumDisplayAmounts(displayedRows.value.map((row) => row.amount));
  const firstColKey = String(visibleContractLedgerColumns.value[0]?.colKey ?? "name");
  return [
    {
      [firstColKey]: `本页合计（${displayedRows.value.length} 笔）`,
      amount: count > 0 ? formatCentsBigIntYuan(totalCents) : "—"
    }
  ];
});
const syncedKeyword = computed({
  get: () => (props.formalLedgerOnly ? formalFilters.keyword : contractFilters.keyword),
  set: (value: string) => {
    if (props.formalLedgerOnly) {
      formalFilters.keyword = value;
      formalApplied.value = { ...formalFilters };
    } else {
      contractFilters.keyword = value;
    }
  }
});
const syncedStatus = computed({
  get: () => (props.formalLedgerOnly ? formalFilters.status : contractFilters.contractStatus),
  set: (value: string) => {
    if (props.formalLedgerOnly) {
      formalFilters.status = value;
      formalApplied.value = { ...formalFilters };
    } else {
      contractFilters.contractStatus = value;
    }
  }
});
const syncedPage = computed({
  get: () => lifecycleMeta.value.page,
  set: (value: number) => {
    lifecycleMeta.value.page = value;
  }
});
let syncingExternalContractQuery = false;
const contractUrlSync = useUrlQuerySync({
  route,
  router,
  fields: {
    ...(props.formalLedgerOnly
      ? {}
      : {
          view: {
            type: "enum",
            state: activeTab,
            allowed: ["formal_ledger", "my_drafts", "returned_for_revision", "ended"],
            defaultValue: "formal_ledger",
            parse: routeLifecycleView,
            keepDefault: true,
            debounceMs: 0
          }
        }),
    q: { type: "string", state: syncedKeyword },
    status: { type: "string", state: syncedStatus, debounceMs: 0 },
    page: { type: "page", state: syncedPage }
  },
  onExternalSync: () => {
    syncingExternalContractQuery = true;
    if (!showFullFormalLedger.value) {
      void loadContractLifecycleLedger();
    }
    queueMicrotask(() => {
      syncingExternalContractQuery = false;
    });
  }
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
    ? ["contractNo", "name", "partyA", "partyB", "initiatorName", "amount"]
    : ["name", "partyA", "partyB", "project", "initiatorName", "currentNode", "contractNo"];
  const columns = contractLedgerColumns.filter((column) =>
    column.colKey === "operation" ||
    column.colKey === "contractRelationshipLabel" ||
    (activeTab.value === "returned_for_revision" && column.colKey === "returnReason") ||
    visible.has(String(column.colKey))
  );
  return [
    ...priority.flatMap((key) => columns.filter((column) => column.colKey === key)),
    ...columns.filter((column) => !priority.includes(String(column.colKey)))
  ];
});
const mobileSummaryColumnKeys = ["name", "contractNo", "project", "partyA", "partyB", "initiatorName", "currentNode", "operation"];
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

function goNewContract() {
  openRouteInNewTab(router, "/合同工作台/新建");
}

function handleNewContractOption(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "inside") {
    goNewContract();
    return;
  }
  if (value === "outside" || value === "upward") {
    openRouteInNewTab(router, {
      path: "/合同工作台/表外对上新建",
      query: { type: value }
    });
  }
}

function handleSignedRecordOption(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "outside" || value === "upward" || value === "owner") {
    openQuickRecordPicker(value);
  }
}

function handleTakeoverOption(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "in_ledger" || value === "affiliate" || value === "upward") {
    openRouteInNewTab(router, {
      path: "/历史合同接管",
      query: { relationship: value }
    });
  }
}

function openQuickRecordPicker(target: "outside" | "upward" | "owner") {
  openRouteInNewTab(router, {
    path: "/合同工作台/已签补录",
    query: { type: target }
  });
}

function recordRouteLocation(row: ContractLedgerRow & ContractLifecycleLedgerRow): RouteLocationRaw | null {
  if (!props.formalLedgerOnly && isHistoricalTakeoverLedgerRow(row)) {
    if (
      !canReadTakeovers.value ||
      row.takeoverReadable === false ||
      row.takeoverStatus === "abandoned"
    ) {
      return { path: `/合同管理/${encodeURIComponent(row.id)}` };
    }
    return historicalTakeoverRouteForContractLedgerRow(row);
  }
  if (!isLedgerView.value) {
    return {
      path: `/合同工作台/${encodeURIComponent(contractWorkbenchRouteContractId(row))}`,
      query: row.contractVersionId ? { versionId: row.contractVersionId } : undefined
    };
  }
  const versionId = activeTab.value === "ended" ? row.contractVersionId : undefined;
  return {
    path: `/合同管理/${encodeURIComponent(row.id)}`,
    query: versionId ? { versionId } : undefined
  };
}

function paymentWorkbenchRouteLocation(row: ContractLedgerRow & ContractLifecycleLedgerRow): RouteLocationRaw | null {
  const projectId = row.projectId?.trim();
  const contractId = contractWorkbenchRouteContractId(row);
  if (!projectId || !contractId) return null;
  return {
    path: "/付款工作台",
    query: {
      project: projectId,
      contract: contractId
    }
  };
}

function recordActionLabel(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  if (!isLedgerView.value) {
    if (!props.formalLedgerOnly && isHistoricalTakeoverLedgerRow(row)) {
      return historicalTakeoverLedgerOperationLabel(row);
    }
    return activeTab.value === "my_drafts"
      ? (canDeleteDraftFromLedger(row) ? "进入工作台删除草稿" : "进入工作台")
      : "继续办理";
  }
  return !props.formalLedgerOnly && isHistoricalTakeoverLedgerRow(row)
    ? historicalTakeoverLedgerOperationLabel(row)
    : "查看详情";
}

function openRecord(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  if (!props.formalLedgerOnly && isHistoricalTakeoverLedgerRow(row)) {
    return openHistoricalTakeoverRow(row);
  }
  if (!isLedgerView.value) return openLifecycleRow(row);
  openDetail(row.id, activeTab.value === "ended" ? row.contractVersionId : undefined);
}

function canOpenSignedChange(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  return !props.formalLedgerOnly && activeTab.value === "formal_ledger" && canManageContracts.value && !isHistoricalTakeoverLedgerRow(row);
}

function canInitiatePayment(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  return (
    activeTab.value === "formal_ledger" &&
    row.canCreatePayment === true &&
    Boolean(row.projectId?.trim())
  );
}

function openDetail(contractId: string, versionId?: string, signedChange = false) {
  openRouteInNewTab(router, {
    path: `/合同管理/${encodeURIComponent(contractId)}`,
    query: signedChange ? { signedChange: "1" } : versionId ? { versionId } : undefined
  });
}

function openLifecycleRow(row: ContractLedgerRow & ContractLifecycleLedgerRow) {
  openRouteInNewTab(router, {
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
  openRouteInNewTab(router, target);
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
  const storage = getPreferenceStorage();
  if (!storageKey || !storage?.getItem(storageKey)) {
    visibleContractColumnKeys.value = [...defaultContractColumnKeys];
    return;
  }
  visibleContractColumnKeys.value = readPersonalTablePreferences(
    storage,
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
watch(() => props.formalLedgerOnly, (formal, previousFormal) => {
  if (formal) {
    activeTab.value = "formal_ledger";
  }
  if (formal !== previousFormal) {
    lifecycleMeta.value.page = 1;
    void loadContractLedger();
  }
  if (formal && !previousFormal) void loadFormalProjects();
});
watch(contractPreferenceStorageKey, loadContractColumnPreferences, { immediate: true });
watch(activeTab, () => {
  if (syncingExternalContractQuery) return;
  lifecycleMeta.value.page = 1;
  void loadContractLifecycleLedger();
});
watch(canManageContracts, (allowed) => {
  if (allowed || activeTab.value !== "my_drafts") return;
  activeTab.value = "formal_ledger";
});

const relationshipLedgerAnchor = ref<HTMLElement | null>(null);
const relationshipLedgerMounted = ref(
  Boolean(route.query.ledgerSection || route.query.contractHandling)
);
let relationshipLedgerObserver: IntersectionObserver | null = null;

onMounted(() => {
  if (!props.formalLedgerOnly && route.query.view !== activeTab.value) {
    contractUrlSync.flush();
  }
  if (!showFullFormalLedger.value) {
    void loadContractLedger();
    if (props.formalLedgerOnly) void loadFormalProjects();
  }
  if (!props.formalLedgerOnly && !relationshipLedgerMounted.value && relationshipLedgerAnchor.value && typeof IntersectionObserver !== "undefined") {
    relationshipLedgerObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          relationshipLedgerMounted.value = true;
          relationshipLedgerObserver?.disconnect();
          relationshipLedgerObserver = null;
        }
      },
      { rootMargin: "240px 0px" }
    );
    relationshipLedgerObserver.observe(relationshipLedgerAnchor.value);
  } else if (!props.formalLedgerOnly) {
    relationshipLedgerMounted.value = true;
  }
});
onBeforeUnmount(() => {
  relationshipLedgerObserver?.disconnect();
  relationshipLedgerObserver = null;
});
</script>

<style scoped>
.contract-list-page {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
  color: var(--jg-color-text-primary);
}

.contract-header-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
  overflow: hidden;
  white-space: nowrap;
}

.contract-card-tabs {
  min-height: 44px;
}

.contract-card-tabs h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.contract-card-count {
  flex-shrink: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.contract-tabs {
  flex: 1;
  min-width: 0;
}

.contract-tabs :deep(.t-tabs__nav-container::after),
.contract-tabs :deep(.t-tabs__content) {
  display: none;
}

.contract-tabs :deep(.t-tabs__bar) {
  height: 2px;
  background: var(--jg-color-brand);
}

.contract-tabs :deep(.t-tabs__nav-item) {
  min-height: 44px;
  padding: 0 var(--jg-space-md);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.contract-tabs :deep(.t-tabs__nav-item.t-is-active) {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
}

.contract-relationship-tab {
  min-width: 0;
}

.contract-inline-banner {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.contract-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.contract-toolbar__fields {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.contract-toolbar__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  flex-shrink: 0;
}

.filter-field {
  display: grid;
  gap: 4px;
  min-width: 170px;
}

.filter-field--keyword {
  min-width: min(100%, 260px);
  max-width: 340px;
  flex: 1;
}

.filter-field > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.column-settings {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.column-settings strong {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.data-section {
  min-width: 0;
}

.data-feedback {
  margin: var(--jg-space-md);
}

.data-section :deep(.t-table__content) {
  overflow-x: auto;
}

.data-section :deep(.t-table th) {
  height: 40px;
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.data-section :deep(.t-table td) {
  height: 52px;
  font-size: var(--jg-font-size-body);
  font-variant-numeric: tabular-nums;
}

.contract-amount {
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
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
  .contract-card-count {
    display: none;
  }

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
