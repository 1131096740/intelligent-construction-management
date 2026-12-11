<template>
  <section
    ref="paymentPage"
    class="payment-page jg-responsive-ledger"
  >
    <BusinessPageHeader title="付款台账">
      <template #actions>
        <t-button
          variant="outline"
          size="small"
          :disabled="ledgerLoading || Boolean(errorMessage)"
          @click="showExport = true"
        >
          导出当前筛选
        </t-button>
        <JgBusinessRecordLink
          :to="createWorkbenchLocation"
          appearance="button-primary"
          size="small"
          label="新建付款申请"
        />
      </template>
    </BusinessPageHeader>

    <t-alert
      class="payment-ledger-guide"
      theme="info"
      message="本页展示合同付款申请及历史合同接管确认的期初已付（标明「历史接管期初」，仅用于台账展示与应付核销、不重复扣减当前可用资金）；费用报销、综合采购付款、零星材料付款与暂支放款请在「资金办理工作台」统一办理。"
    >
      <template
        v-if="canOpenFundsWorkbench"
        #operation
      >
        <t-button
          size="small"
          variant="text"
          theme="primary"
          @click="router.push('/统一资金办理工作台')"
        >
          前往资金办理工作台
        </t-button>
      </template>
    </t-alert>

    <section
      class="jg-ledger-card payment-ledger-card"
      aria-label="付款台账"
    >
      <div class="jg-ledger-card__tabs payment-ledger-card__head">
        <t-tabs
          v-model="activeView"
          class="payment-ledger-tabs"
        >
          <t-tab-panel
            value="formal_ledger"
            :label="`正式台账 ${lifecycleSummary.formal_ledger}`"
          />
          <t-tab-panel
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
        <div class="sr-only"><h2>付款记录</h2></div>
        <span class="payment-ledger-card__count">
          {{ errorMessage ? "当前记录暂不可用" : `当前显示 ${filteredPaymentLedgerRows.length} 条` }}
        </span>
      </div>

      <div
        v-if="activeView === 'my_drafts'"
        class="payment-ledger-banner"
      >
        <t-alert
          theme="info"
          title="付款申请不保存服务端草稿"
          message="付款工作台中的内容仅在当前页面填写；提交成功前不会形成付款台账记录。"
        />
      </div>

      <BusinessTableToolbar
        title="付款台账筛选"
        appearance="embedded"
      >
      <template #actions>
        <t-button
          size="small"
          variant="outline"
          :aria-expanded="showFilters"
          @click="showFilters = !showFilters"
        >
          {{ showFilters ? "收起筛选" : "筛选" }}
        </t-button>
        <t-button
          size="small"
          variant="text"
          class="jg-desktop-record-list"
          @click="showColumnSettings = !showColumnSettings"
        >
          {{ showColumnSettings ? "收起列设置" : "列设置" }}
        </t-button>
        <t-button
          size="small"
          variant="outline"
          :loading="ledgerLoading"
          @click="applyPaymentFilters"
        >
          查询
        </t-button>
        <t-button
          size="small"
          variant="text"
          @click="resetPaymentFilters"
        >
          重置筛选
        </t-button>
      </template>

      <label
        v-for="field in paymentFilterFields"
        v-show="field.type === 'keyword' || showFilters"
        :key="field.key"
        :class="['filter-field', { 'filter-field--keyword': field.type === 'keyword' }]"
      >
        <span>{{ field.label }}</span>
        <t-input
          v-if="field.type === 'keyword'"
          v-model="paymentFilters[field.key]"
          :placeholder="field.placeholder"
          size="small"
          clearable
          @enter="applyPaymentFilters"
        />
        <t-date-picker
          v-else-if="field.type === 'date'"
          v-model="paymentFilters[field.key]"
          value-type="YYYY-MM-DD"
          size="small"
          clearable
        />
        <t-select
          v-else
          v-model="paymentFilters[field.key]"
          :options="optionsForFilter(field.key)"
          size="small"
          @change="applyPaymentFilters"
        />
      </label>
      <label
        v-if="showFilters"
        class="filter-field mobile-sort jg-mobile-record-list"
      >
        <span>排序</span>
        <t-select
          :value="tableSort ? `${tableSort.key}:${tableSort.direction}` : ''"
          :options="mobileSortOptions"
          size="small"
          @change="changeMobileSort"
        />
      </label>
    </BusinessTableToolbar>

    <div
      v-if="exportFilters.length"
      class="applied-filters"
      aria-label="当前筛选"
    >
      <t-tag
        v-for="filter in exportFilters"
        :key="filter.label"
        variant="outline"
      >
        {{ filter.label }} · {{ filter.value }}
      </t-tag>
    </div>

    <LedgerColumnSettings
      v-if="showColumnSettings"
      class="jg-desktop-record-list"
      :columns="paymentColumnOptions.map((option) => ({ key: option.key, label: option.title, required: exportColumns.find((column) => column.key === exportColumnKey(option.key))?.required }))"
      :visible-column-keys="visiblePaymentColumnKeys"
      :column-order="preferences.columnOrder"
      :column-widths="preferences.columnWidths"
      @update:visible-column-keys="onPaymentColumnsChange"
      @update:column-order="onPaymentColumnOrderChange"
      @update:column-widths="onPaymentColumnWidthsChange"
    />

    <section class="ledger-section">
      <BusinessFeedback
        v-if="errorMessage"
        class="ledger-error"
        state="error"
        title="付款记录暂时无法读取"
        :description="errorMessage"
        action-label="重新加载"
        @action="loadPaymentLedger"
      />

      <div class="jg-table-region jg-table-region--wide jg-desktop-record-list">
        <t-table
          v-if="!errorMessage && (ledgerLoading || filteredPaymentLedgerRows.length)"
          row-key="id"
          size="small"
          table-layout="fixed"
          :columns="visiblePaymentLedgerColumns"
          :data="filteredPaymentLedgerRows"
          :foot-data="paymentPageFootData"
          :header-affixed-top="LEDGER_STICKY_HEADER_AFFIX"
          :loading="ledgerLoading"
          :sort="tableSort ? { sortBy: tableSort.key, descending: tableSort.direction === 'desc' } : undefined"
          horizontal-scroll-affixed-bottom
          @sort-change="onSortChange"
        >
          <template #paymentNo="{ row }">
            <div class="payment-no-cell">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="row.detailPath"
                :business-type="row.detailPath ? undefined : 'payment'"
                :record-id="row.detailPath ? undefined : row.id"
                :label="row.paymentNo"
                mono
              />
              <t-tag
                v-if="row.sourceLabel"
                size="small"
                variant="outline"
                theme="warning"
              >
                {{ row.sourceLabel }}
              </t-tag>
            </div>
          </template>
          <template #requestedAmount="{ row }">
            <span class="jg-money">{{ row.requestedAmount }}</span>
          </template>
          <template #paidAmountCents="{ row }">
            <span class="jg-money">{{ formatPaidAmount(row.paidAmountCents) }}</span>
          </template>
          <template #approvalStatus="{ row }">
            <t-tag
              size="small"
              :theme="statusTagTheme(row.approvalTone)"
              variant="light"
            >
              {{ row.approvalStatus }}
            </t-tag>
          </template>
          <template #paymentStatus="{ row }">
            <t-tag
              size="small"
              :theme="statusTagTheme(row.paymentTone)"
              variant="light"
            >
              {{ row.paymentStatus }}
            </t-tag>
          </template>
          <template #operation="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row.detailPath"
              :business-type="row.detailPath ? undefined : 'payment'"
              :record-id="row.detailPath ? undefined : row.id"
              size="small"
              :disabled="ledgerLoading"
              :data-payment-detail-id="row.id"
              :label="row.detailPath ? '查看原单' : '查看详情'"
            />
          </template>
        </t-table>
      </div>

      <div
        v-if="!errorMessage"
        class="jg-mobile-record-list"
        :aria-busy="ledgerLoading"
      >
        <article
          v-for="row in filteredPaymentLedgerRows"
          :key="row.id"
          class="payment-record"
          :aria-label="row.paymentNo"
        >
          <div class="payment-record__summary">
            <div>
              <strong>{{ row.counterparty || row.paymentNo }}</strong>
              <span v-if="row.counterparty">{{ row.paymentNo }}</span>
              <span>{{ row.project }}</span>
              <span v-if="row.signingParty && row.signingParty !== '待确定'">付款主体：{{ row.signingParty }}</span>
              <span v-if="row.contractName && row.contractName !== '—'">合同：{{ row.contractName }}</span>
              <span v-if="row.paymentMatter && row.paymentMatter !== '—'">事由：{{ row.paymentMatter }}</span>
              <span v-if="row.initiatorName && row.initiatorName !== '—'">经办人：{{ row.initiatorName }}</span>
            </div>
            <dl class="payment-record__amounts">
              <div><dt>申请金额</dt><dd>{{ row.requestedAmount }}</dd></div>
              <div><dt>已实付金额</dt><dd>{{ formatPaidAmount(row.paidAmountCents) }}</dd></div>
            </dl>
          </div>
          <div class="payment-record__actions">
            <div class="payment-record__statuses">
              <t-tag
                v-if="row.sourceLabel"
                size="small"
                variant="outline"
                theme="warning"
              >
                {{ row.sourceLabel }}
              </t-tag>
              <t-tag
                size="small"
                :theme="statusTagTheme(row.approvalTone)"
                variant="light"
              >
                {{ row.approvalStatus }}
              </t-tag>
              <t-tag
                size="small"
                :theme="statusTagTheme(row.paymentTone)"
                variant="light"
              >
                {{ row.paymentStatus }}
              </t-tag>
            </div>
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row.detailPath"
              :business-type="row.detailPath ? undefined : 'payment'"
              :record-id="row.detailPath ? undefined : row.id"
              appearance="mobile-primary"
              :disabled="ledgerLoading"
              :data-payment-detail-id="row.id"
              :label="row.detailPath ? '查看原单' : '查看详情'"
            />
          </div>
        </article>
      </div>

      <t-pagination
        v-if="!errorMessage && lifecycleMeta.total > lifecycleMeta.pageSize"
        :current="lifecycleMeta.page"
        :page-size="lifecycleMeta.pageSize"
        :total="lifecycleMeta.total"
        @current-change="changeLifecyclePage"
      />

      <EmptyBusinessState
        v-if="!errorMessage && !ledgerLoading && !filteredPaymentLedgerRows.length"
        title="当前条件下暂无付款记录"
        description="可以调整筛选条件；如需发起新申请，请从付款工作台选择有效业务来源。"
        :actions="[{ label: '新建付款申请', to: '/付款工作台/新建' }]"
      />

      <p
        v-if="exportError"
        class="ledger-export-error"
        role="alert"
      >
        {{ exportError }}
      </p>

      <BusinessStatusSummary
        class="ledger-summary"
        :items="summaryValues"
        appearance="metrics"
      />

      <footer class="jg-ledger-card__footer ledger-footer">
        <span>数据范围</span>
        <p>
          {{ errorMessage
            ? "数据成功加载后，将在此说明本次展示范围。"
            : paymentPaginationBlockReason }}
        </p>
      </footer>
    </section>
    </section>

    <RegisteredPaymentExecutionPanel @recorded="refreshPaymentViews" />
    <ContractRelationshipLedger
      ref="relationshipLedger"
      initial-section="payments"
    />

    <section
      class="payment-rules"
      aria-label="付款办理规则"
    >
      <div>
        <strong>付款办理规则</strong>
        <span>审批通过不等于实际付款。</span>
      </div>
      <t-button
        size="small"
        variant="text"
        @click="showPaymentRules = !showPaymentRules"
      >
        {{ showPaymentRules ? "收起规则" : "查看规则" }}
      </t-button>
      <ul v-if="showPaymentRules">
        <li
          v-for="rule in paymentRules"
          :key="rule"
        >
          {{ rule }}
        </li>
      </ul>
    </section>

    <LedgerExportDialog
      v-model:visible="showExport"
      title="导出付款台账"
      :row-count="lifecycleMeta.total"
      :filters="exportFilters"
      :columns="exportColumns"
      :visible-column-keys="visibleExportColumnKeys"
      :busy="exporting"
      @confirm="confirmExport"
    />
  </section>
</template>

<script setup lang="ts">
import RegisteredPaymentExecutionPanel from "./RegisteredPaymentExecutionPanel.vue";
import { formatUnknownApiError } from "../../api/error-message";
import ContractRelationshipLedger from "../../components/ContractRelationshipLedger.vue";
import { hasNavigationEntryAccess, type DraftLedgerView } from "@jiangkong/shared-domain";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, toRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  LEDGER_STICKY_HEADER_AFFIX,
  formatCentsBigIntYuan,
  sumCentsValues,
  sumDisplayAmounts
} from "../../lib/ledger-totals";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import {
  downloadPaymentLedgerExport,
  fetchPaymentLifecycleLedger,
  fetchProjects,
  type PaymentLifecycleLedgerRow
} from "../../api/core-flow-read.api";
import LedgerExportDialog from "../../components/LedgerExportDialog.vue";
import LedgerColumnSettings from "../../components/LedgerColumnSettings.vue";
import {
  mergeAddedDefaultColumns,
  normalizeColumnOrder,
  normalizeColumnWidths,
  normalizeVisibleColumnKeys,
  readPersonalTablePreferences,
  writePersonalTablePreferences,
  type PersonalTableSort
} from "../../app/personal-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import BusinessTableToolbar from "../../components/BusinessTableToolbar.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import { centsTextToYuanText } from "../../lib/money";
import type {
  PaymentFilterKey,
  PaymentLedgerFilters,
  PaymentLedgerRow,
  PaymentTone
} from "./payment-list.config";
import {
  emptyPaymentLedgerFilters,
  paymentFilterFields,
  paymentLedgerColumns,
  paymentLedgerFilterOptions,
  paymentPaginationBlockReason,
  paymentRules,
  paymentSummaryItems
} from "./payment-list.config";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const canOpenFundsWorkbench = computed(() =>
  hasNavigationEntryAccess(
    "fund_handling_workbench",
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  )
);
const errorMessage = ref("");
const paymentLedgerRows = ref<(PaymentLedgerRow & PaymentLifecycleLedgerRow)[]>([]);
const paymentFilters = reactive(emptyPaymentLedgerFilters());
const paymentPage = ref<HTMLElement | null>(null);
interface PaymentLedgerPosition {
  userId: string;
  paymentId: string;
  filters: PaymentLedgerFilters;
  sort: PersonalTableSort | null;
  page: number;
}

const historyPosition = window.history.state?.paymentLedgerPosition as PaymentLedgerPosition | undefined;
const returnPosition = historyPosition?.userId === auth.user?.id ? historyPosition : undefined;
let pendingReturnFocus = returnPosition?.paymentId;
const displayedFilters = ref({ ...paymentFilters });
const ledgerLoading = ref(false);
let ledgerGeneration = 0;
const relationshipLedger = ref<{ refresh: () => Promise<void> } | null>(null);
const showColumnSettings = ref(false);
const showFilters = ref(false);
const showPaymentRules = ref(false);
const showExport = ref(false);
const exporting = ref(false);
const exportError = ref("");
const tableSort = ref<PersonalTableSort | null>(null);
const mobileSortOptions = [
  { value: "", label: "默认排序" },
  { value: "updatedAt:desc", label: "最近更新优先" },
  { value: "updatedAt:asc", label: "最早更新优先" },
  { value: "requestedAmount:desc", label: "申请金额从高到低" },
  { value: "requestedAmount:asc", label: "申请金额从低到高" }
];
const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const preferences = ref({
  columnOrder: [] as string[],
  columnWidths: {} as Record<string, number>
});
const lifecycleViews = new Set<DraftLedgerView>([
  "formal_ledger",
  "my_drafts",
  "returned_for_revision",
  "ended"
]);
function routeLifecycleView(value: unknown): DraftLedgerView {
  return typeof value === "string" && lifecycleViews.has(value as DraftLedgerView)
    ? value as DraftLedgerView
    : "formal_ledger";
}
const activeView = ref<DraftLedgerView>(routeLifecycleView(route.query.view));
const configurablePaymentColumnKeys = paymentLedgerColumns
  .map((column) => String(column.colKey))
  .filter((key) => key !== "operation");
const visiblePaymentColumnKeys = ref<string[]>([...configurablePaymentColumnKeys]);
const ledgerSummary = ref({
  formalRequestedAmountCents: "0",
  formalPaidAmountCents: "0",
  pendingApproval: 0,
  pendingPayment: 0,
  paid: 0
});
const lifecycleSummary = ref({
  formal_ledger: 0,
  my_drafts: 0,
  returned_for_revision: 0,
  ended: 0
});
const lifecycleMeta = ref({ page: 1, pageSize: 20, total: 0, totalPages: 0 });

const summaryValues = computed(() => {
  const values = [
    `¥${centsTextToYuanText(ledgerSummary.value.formalRequestedAmountCents)}`,
    `¥${centsTextToYuanText(ledgerSummary.value.formalPaidAmountCents)}`,
    ledgerSummary.value.pendingApproval,
    ledgerSummary.value.pendingPayment,
    ledgerSummary.value.paid
  ];

  return paymentSummaryItems.map((item, index) => ({
    ...item,
    value: errorMessage.value ? "—" : String(values[index] ?? 0)
  }));
});
const filteredPaymentLedgerRows = computed(() => paymentLedgerRows.value);
const paymentPageFootData = computed(() => {
  if (!filteredPaymentLedgerRows.value.length) return [];
  const requested = sumDisplayAmounts(
    filteredPaymentLedgerRows.value.map((row) => row.requestedAmount)
  );
  const paid = sumCentsValues(
    filteredPaymentLedgerRows.value.map((row) => row.paidAmountCents)
  );
  const firstColKey = String(visiblePaymentLedgerColumns.value[0]?.colKey ?? "paymentNo");
  return [
    {
      [firstColKey]: `本页合计（${filteredPaymentLedgerRows.value.length} 笔）`,
      requestedAmount: requested.count > 0 ? formatCentsBigIntYuan(requested.totalCents) : "—",
      paidAmountCents: paid.count > 0 ? formatCentsBigIntYuan(paid.totalCents) : "—"
    }
  ];
});
const syncedPaymentPage = computed({
  get: () => lifecycleMeta.value.page,
  set: (value: number) => {
    lifecycleMeta.value.page = value;
  }
});
let syncingExternalPaymentQuery = false;
const paymentUrlSync = useUrlQuerySync({
  route,
  router,
  fields: {
    view: {
      type: "enum",
      state: activeView,
      allowed: ["formal_ledger", "my_drafts", "returned_for_revision", "ended"],
      defaultValue: "formal_ledger",
      parse: routeLifecycleView,
      keepDefault: true,
      debounceMs: 0
    },
    q: { type: "string", state: toRef(paymentFilters, "keyword") },
    status: { type: "string", state: toRef(paymentFilters, "status"), debounceMs: 0 },
    page: { type: "page", state: syncedPaymentPage }
  },
  onExternalSync: () => {
    syncingExternalPaymentQuery = true;
    void loadPaymentLedger();
    queueMicrotask(() => {
      syncingExternalPaymentQuery = false;
    });
  }
});
const filterOptions = computed(() => paymentLedgerFilterOptions(paymentLedgerRows.value));
const paymentPreferenceStorageKey = computed(() =>
  auth.user?.id ? `jiangkong:web-admin:payment-ledger:${auth.user.id}` : ""
);
const paymentColumnOptions = computed(() =>
  paymentLedgerColumns
    .filter((column) => column.colKey !== "operation")
    .map((column) => ({ key: String(column.colKey), title: String(column.title) }))
);
const visiblePaymentLedgerColumns = computed(() => {
  const visible = new Set(visiblePaymentColumnKeys.value);
  const byKey = new Map(paymentLedgerColumns.map((column) => [String(column.colKey), column]));
  const order = preferences.value.columnOrder.length
    ? preferences.value.columnOrder
    : configurablePaymentColumnKeys;
  const ordered = order
    .map((key) => byKey.get(key))
    .filter((column): column is (typeof paymentLedgerColumns)[number] => Boolean(column))
    .filter((column) => visible.has(String(column.colKey)))
    .map((column) => ({
      ...column,
      width: preferences.value.columnWidths[String(column.colKey)] ?? column.width,
      sorter: column.colKey === "updatedAt" || column.colKey === "requestedAmount"
    }));
  const operation = paymentLedgerColumns.find((column) => column.colKey === "operation");
  return operation ? [...ordered, { ...operation }] : ordered;
});
const serverExportColumns = ref<Array<{ key: string; header: string; required: boolean }>>([]);
const exportColumns = computed(() => serverExportColumns.value.map((column) => ({
  key: column.key,
  label: column.header,
  required: column.required
})));
function exportColumnKey(key: string) {
  if (key === "requestedAmount") return "requestedAmountYuan";
  if (key === "paidAmountCents") return "paidAmountYuan";
  return key;
}
const visibleExportColumnKeys = computed(() => visiblePaymentColumnKeys.value.map(exportColumnKey));
const exportFilters = computed(() => {
  const filters: Array<{ label: string; value: string }> = [];
  const project = projectOptions.value.find((option) => option.value === displayedFilters.value.projectId);
  if (project) filters.push({ label: "项目", value: project.label });
  if (displayedFilters.value.dateFrom) filters.push({ label: "开始日期", value: displayedFilters.value.dateFrom });
  if (displayedFilters.value.dateTo) filters.push({ label: "结束日期", value: displayedFilters.value.dateTo });
  if (displayedFilters.value.status) filters.push({ label: "审批/实付状态", value: displayedFilters.value.status });
  if (displayedFilters.value.keyword.trim()) filters.push({ label: "关键词", value: displayedFilters.value.keyword.trim() });
  return filters;
});

function optionsForFilter(key: PaymentFilterKey) {
  if (key === "keyword" || key === "dateFrom" || key === "dateTo") return [];
  if (key === "projectId") {
    return [{ label: "全部项目", value: "" }, ...projectOptions.value];
  }
  const options = filterOptions.value.status;
  const selected = paymentFilters.status;
  if (selected && !options.some((option) => option.value === selected)) {
    return [...options, { label: selected, value: selected }];
  }
  return options;
}

const createWorkbenchLocation = computed(() => {
  const project = typeof route.query.project === "string" ? route.query.project.trim() : "";
  return project
    ? { path: "/付款工作台/新建", query: { project } }
    : "/付款工作台/新建";
});

function applyPaymentFilters() {
  lifecycleMeta.value.page = 1;
  void loadPaymentLedger();
}

function resetPaymentFilters() {
  Object.assign(paymentFilters, emptyPaymentLedgerFilters());
  tableSort.value = null;
  lifecycleMeta.value.page = 1;
  void loadPaymentLedger();
}

function onSortChange(context: { sortBy?: string; descending?: boolean }) {
  tableSort.value = context.sortBy
    ? { key: context.sortBy, direction: context.descending ? "desc" : "asc" }
    : null;
  savePaymentColumnPreferences();
  lifecycleMeta.value.page = 1;
  void loadPaymentLedger();
}

function changeMobileSort(value: unknown) {
  const [sortBy, direction] = String(value).split(":");
  onSortChange({ sortBy, descending: direction === "desc" });
}

function formatPaidAmount(amountCents: string) {
  return amountCents == null ? "—" : `¥${centsTextToYuanText(amountCents)}`;
}

function ledgerQueryParams(filters: PaymentLedgerFilters) {
  return {
    projectId: filters.projectId || undefined,
    dateFrom: filters.dateFrom || undefined,
    dateTo: filters.dateTo || undefined,
    status: filters.status || undefined,
    keyword: filters.keyword.trim() || undefined,
    sort: tableSort.value
      ? `${tableSort.value.key === "requestedAmount" ? "requestedAmountCents" : tableSort.value.key}:${tableSort.value.direction}`
      : undefined
  };
}

async function confirmExport() {
  exporting.value = true;
  exportError.value = "";
  try {
    await downloadPaymentLedgerExport(activeView.value, {
      ...ledgerQueryParams(displayedFilters.value),
      columns: visibleExportColumnKeys.value.join(",")
    });
    showExport.value = false;
  } catch (cause) {
    exportError.value = formatUnknownApiError(cause, "导出付款台账失败");
  } finally {
    exporting.value = false;
  }
}

function onPaymentColumnsChange(keys: string[]) {
  visiblePaymentColumnKeys.value = normalizeVisibleColumnKeys(
    keys,
    configurablePaymentColumnKeys
  );
  savePaymentColumnPreferences();
}

function onPaymentColumnOrderChange(order: string[]) {
  preferences.value.columnOrder = normalizeColumnOrder(
    order,
    configurablePaymentColumnKeys
  );
  savePaymentColumnPreferences();
}

function onPaymentColumnWidthsChange(widths: Record<string, number>) {
  preferences.value.columnWidths = normalizeColumnWidths(
    widths,
    configurablePaymentColumnKeys
  );
  savePaymentColumnPreferences();
}

const NEWLY_ADDED_PAYMENT_COLUMNS = [
  "signingParty",
  "contractName",
  "paymentMatter",
  "initiatorName"
] as const;

function loadPaymentColumnPreferences() {
  const storageKey = paymentPreferenceStorageKey.value;
  if (!storageKey) {
    visiblePaymentColumnKeys.value = [...configurablePaymentColumnKeys];
    preferences.value = { columnOrder: [...configurablePaymentColumnKeys], columnWidths: {} };
    return;
  }
  const storage = getPreferenceStorage();
  const saved = readPersonalTablePreferences(
    storage,
    storageKey,
    configurablePaymentColumnKeys
  );
  visiblePaymentColumnKeys.value = mergeAddedDefaultColumns(
    storage,
    storageKey,
    saved.visibleColumnKeys,
    configurablePaymentColumnKeys,
    NEWLY_ADDED_PAYMENT_COLUMNS
  );
  preferences.value = {
    columnOrder: normalizeColumnOrder(saved.columnOrder, configurablePaymentColumnKeys),
    columnWidths: normalizeColumnWidths(saved.columnWidths, configurablePaymentColumnKeys)
  };
  tableSort.value = saved.sort;
}

function savePaymentColumnPreferences() {
  const storageKey = paymentPreferenceStorageKey.value;
  if (!storageKey) return;
  writePersonalTablePreferences(getPreferenceStorage(), storageKey, {
    query: paymentFilters.keyword,
    visibleColumnKeys: visiblePaymentColumnKeys.value,
    columnOrder: preferences.value.columnOrder,
    columnWidths: preferences.value.columnWidths,
    sort: tableSort.value,
    knownColumnKeys: configurablePaymentColumnKeys
  });
}

function getPreferenceStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function applyRouteProjectFilter(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return;
  const project = projectOptions.value.find(
    (option) => option.value === value.trim() || option.label === value.trim()
  );
  if (project) paymentFilters.projectId = project.value;
}

async function loadPaymentLedger() {
  const request = ++ledgerGeneration;
  const filters = { ...paymentFilters };
  ledgerLoading.value = true;
  errorMessage.value = "";
  try {
    const result = await fetchPaymentLifecycleLedger(
      activeView.value,
      lifecycleMeta.value.page,
      lifecycleMeta.value.pageSize,
      ledgerQueryParams(filters)
    );
    if (request !== ledgerGeneration) return;
    const lastPage = Math.max(1, result.pagination.totalPages);
    if (result.pagination.page > lastPage) {
      lifecycleMeta.value.page = lastPage;
      await loadPaymentLedger();
      return;
    }
    displayedFilters.value = filters;
    serverExportColumns.value = result.columns ?? [];
    paymentLedgerRows.value = result.rows;
    ledgerSummary.value = result.statistics;
    lifecycleSummary.value = result.viewCounts;
    lifecycleMeta.value = result.pagination;
  } catch (error) {
    if (request !== ledgerGeneration) return;
    const reason = formatUnknownApiError(error, "未知错误");
    errorMessage.value = `付款记录读取失败：${reason}。这不代表当前没有付款记录；本页统计与台账暂不可用于判断，请检查网络与权限后重试。`;
  } finally {
    if (request === ledgerGeneration) ledgerLoading.value = false;
  }
  if (request !== ledgerGeneration || !pendingReturnFocus) return;
  await nextTick();
  if (request !== ledgerGeneration || !paymentPage.value) return;
  const rowAction = Array.from(
    paymentPage.value.querySelectorAll<HTMLButtonElement>("[data-payment-detail-id]")
  ).find((button) => button.dataset.paymentDetailId === pendingReturnFocus && button.offsetParent);
  pendingReturnFocus = undefined;
  const keyword = paymentPage.value.querySelector<HTMLInputElement>(".filter-field--keyword input");
  (rowAction ?? keyword)?.focus();
}

onBeforeUnmount(() => { ledgerGeneration++; });

function refreshPaymentViews() {
  void loadPaymentLedger();
  void relationshipLedger.value?.refresh();
}

function changeLifecyclePage(page: number) {
  lifecycleMeta.value.page = page;
  void loadPaymentLedger();
}

function statusTagTheme(tone: PaymentTone) {
  return tone;
}

watch(() => route.query.project, applyRouteProjectFilter, { immediate: true });
watch(paymentPreferenceStorageKey, loadPaymentColumnPreferences, { immediate: true });
watch(activeView, () => {
  if (syncingExternalPaymentQuery) return;
  lifecycleMeta.value.page = 1;
  void loadPaymentLedger();
});

onMounted(async () => {
  if (route.query.view !== activeView.value) {
    paymentUrlSync.flush();
  }
  try {
    const projects = await fetchProjects();
    projectOptions.value = projects.map((project) => ({ label: project.name, value: project.id }));
  } catch {
    projectOptions.value = [];
  }
  if (returnPosition) {
    Object.assign(paymentFilters, returnPosition.filters);
    tableSort.value = returnPosition.sort;
    lifecycleMeta.value.page = returnPosition.page;
  } else {
    applyRouteProjectFilter(route.query.project);
  }
  void loadPaymentLedger();
});
</script>

<style scoped>
.payment-page {
  display: grid;
  gap: var(--jg-space-lg);
  min-width: 0;
  color: var(--jg-color-text-primary);
}

.filter-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 150px;
}

.filter-field--keyword {
  min-width: 240px;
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

.payment-rules {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-sm) 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.payment-rules > div {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  align-items: baseline;
}

.payment-rules strong {
  font-size: var(--jg-font-size-body);
}

.payment-rules span,
.payment-rules li {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-rules ul {
  display: flex;
  flex: 1 0 100%;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-xl);
  margin: 0;
  padding: var(--jg-space-xs) 0 0 var(--jg-space-lg);
}

.column-settings strong {
  font-size: var(--jg-font-size-body);
}

.ledger-section {
  min-width: 0;
  overflow: hidden;
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.ledger-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.ledger-heading h2,
.ledger-heading p,
.ledger-footer p {
  margin: 0;
}

.ledger-heading h2 {
  font-size: var(--jg-font-size-section-title);
  line-height: var(--jg-line-height-title);
}

.ledger-heading > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.ledger-footer {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.ledger-error {
  margin: var(--jg-space-md) var(--jg-space-lg);
}

.ledger-section :deep(.t-table th) {
  height: var(--jg-layout-table-row-height);
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-table-secondary);
}

.ledger-section :deep(.t-table td) {
  height: var(--jg-layout-table-row-height);
  font-size: var(--jg-font-size-table-secondary);
}

.ledger-section :deep(.t-empty) {
  padding: var(--jg-space-xxl);
}

.ledger-export-error {
  margin: var(--jg-space-md) var(--jg-space-lg) 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

.ledger-footer {
  display: flex;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.ledger-footer span {
  flex: 0 0 auto;
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-semibold);
}

:deep(.t-button:focus-visible),
:deep(.t-link:focus-visible),
:deep(.t-input:focus-within),
:deep(.t-select:focus-within),
:deep(.t-checkbox:focus-within) {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: var(--jg-space-xs);
}

.mobile-sort {
  display: none;
}

.applied-filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.ledger-summary {
  margin: var(--jg-space-md) var(--jg-space-lg);
}

.payment-record {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.payment-record__summary,
.payment-record__actions {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--jg-space-md);
}

.payment-record__summary > div {
  min-width: 0;
  overflow-wrap: anywhere;
}

.payment-record__summary span {
  display: block;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.payment-record__amounts {
  display: grid;
  flex-shrink: 0;
  gap: var(--jg-space-xs);
  margin: 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.payment-record__amounts dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.payment-record__amounts dd {
  margin: 0;
  font-weight: var(--jg-font-weight-semibold);
}

.payment-record__actions {
  align-items: center;
}

.payment-record__actions .t-button {
  flex-shrink: 0;
}

.payment-record__statuses {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.payment-ledger-card__head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.payment-ledger-tabs {
  min-width: 0;
}

.payment-ledger-tabs :deep(.t-tabs__header) {
  background: transparent;
}

.payment-ledger-tabs :deep(.t-tabs__nav-container::after) {
  display: none;
}

.payment-ledger-card__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.payment-ledger-banner {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.payment-ledger-card :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.payment-ledger-card :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}

.payment-no-cell {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

@media (max-width: 720px) {
  .payment-ledger-card__count {
    display: none;
  }
  .mobile-sort.jg-mobile-record-list {
    display: grid;
  }
  .filter-field,
  .filter-field--keyword {
    min-width: 0;
  }
}

@media (max-width: 1100px) {
  .filter-field,
  .filter-field--keyword {
    min-width: 0;
    flex: 1 1 var(--jg-layout-form-field-min-width-compact);
  }
}
</style>
