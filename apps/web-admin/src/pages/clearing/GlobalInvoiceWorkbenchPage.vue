<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import type { TableSort } from "tdesign-vue-next";
import { useAuthStore } from "../../auth/auth.store";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../components/JgMobileRecordCard.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { formatBeijingDateTime } from "../../lib/date-display";
import { formatCentsDisplay } from "../../lib/money";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import {
  fetchGlobalInvoiceCapabilities,
  fetchGlobalInvoiceEvidenceRepairImpacts,
  fetchGlobalInvoices,
  type GlobalInvoiceEvidenceRepairImpact,
  type GlobalInvoiceOption
} from "../../api/global-invoice.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  DEFAULT_GLOBAL_INVOICE_IMPACT_SORT,
  DEFAULT_GLOBAL_INVOICE_SORT,
  resolveNextSmoothSort,
  sortGlobalInvoiceImpactRows,
  sortGlobalInvoiceRows,
  type GlobalInvoiceImpactTableRow,
  type GlobalInvoiceTableRow
} from "./clearing-workbench-table.config";

const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const route = useRoute();
const router = useRouter();
const isCompact = useCompactViewport();
const loading = ref(true);
const loadError = ref("");
const message = ref("");
const canReadHistory = ref(false);
const keyword = ref("");
const globalInvoices = ref<GlobalInvoiceOption[]>([]);
const evidenceRepairImpacts = ref<GlobalInvoiceEvidenceRepairImpact[]>([]);

useUrlQuerySync({
  route,
  router,
  fields: {
    q: { type: "string", state: keyword }
  }
});

const invoiceColumns: readonly JgLedgerColumnDefinition<GlobalInvoiceTableRow>[] = [
  { key: "sellerName", label: "销售方名称", required: true, fixed: "left", defaultWidth: 220, minWidth: 160, cellRole: "full-name", sortable: true },
  { key: "identifier", label: "发票号/凭证号", defaultWidth: 176, minWidth: 140, cellRole: "code" },
  { key: "issueDate", label: "开票日期", defaultWidth: 124, minWidth: 112, cellRole: "time", sortable: true },
  { key: "directionLabel", label: "方向", defaultWidth: 92, minWidth: 80, cellRole: "short" },
  { key: "amountText", label: "价税合计（元）", defaultWidth: 156, minWidth: 132, align: "right", cellRole: "money", sortable: true },
  { key: "statusLabel", label: "状态", defaultWidth: 108, minWidth: 92, cellRole: "short" },
  { key: "allocationCount", label: "历史分配笔数", defaultWidth: 132, minWidth: 112, align: "right", cellRole: "short", sortable: true }
];

const impactColumns: readonly JgLedgerColumnDefinition<GlobalInvoiceImpactTableRow>[] = [
  { key: "sellerName", label: "原发票销售方", required: true, fixed: "left", defaultWidth: 200, minWidth: 150, cellRole: "full-name", sortable: true },
  { key: "identifier", label: "原发票编号", defaultWidth: 168, minWidth: 140, cellRole: "code" },
  { key: "invalidatedAmountText", label: "受影响金额（元）", defaultWidth: 164, minWidth: 140, align: "right", cellRole: "money", sortable: true },
  { key: "reasonLabel", label: "触发原因", defaultWidth: 180, minWidth: 140, cellRole: "full-name" },
  { key: "resolutionStatus", label: "修复状态", defaultWidth: 112, minWidth: 96, cellRole: "short" },
  { key: "createdAt", label: "记录时间", defaultWidth: 164, minWidth: 140, cellRole: "time", sortable: true }
];

const invoiceTablePrefs = useTablePreferences<GlobalInvoiceTableRow>({
  pageId: "global-invoice-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: invoiceColumns,
  defaultSort: DEFAULT_GLOBAL_INVOICE_SORT
});
const impactTablePrefs = useTablePreferences<GlobalInvoiceImpactTableRow>({
  pageId: "global-invoice-impact-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: impactColumns,
  defaultSort: DEFAULT_GLOBAL_INVOICE_IMPACT_SORT
});
const lastInvoiceSort = ref(invoiceTablePrefs.sort.value ?? { ...DEFAULT_GLOBAL_INVOICE_SORT });
const lastImpactSort = ref(impactTablePrefs.sort.value ?? { ...DEFAULT_GLOBAL_INVOICE_IMPACT_SORT });

watch(
  () => invoiceTablePrefs.storageKey.value,
  () => {
    lastInvoiceSort.value = invoiceTablePrefs.sort.value ?? { ...DEFAULT_GLOBAL_INVOICE_SORT };
    lastImpactSort.value = impactTablePrefs.sort.value ?? { ...DEFAULT_GLOBAL_INVOICE_IMPACT_SORT };
  }
);

function handleInvoiceSortChange(nextSort: TableSort) {
  const resolved = resolveNextSmoothSort(nextSort, lastInvoiceSort.value, DEFAULT_GLOBAL_INVOICE_SORT);
  lastInvoiceSort.value = resolved;
  invoiceTablePrefs.setSort(resolved);
}
function handleResetInvoicePreferences() {
  lastInvoiceSort.value = { ...DEFAULT_GLOBAL_INVOICE_SORT };
}
function handleImpactSortChange(nextSort: TableSort) {
  const resolved = resolveNextSmoothSort(nextSort, lastImpactSort.value, DEFAULT_GLOBAL_INVOICE_IMPACT_SORT);
  lastImpactSort.value = resolved;
  impactTablePrefs.setSort(resolved);
}
function handleResetImpactPreferences() {
  lastImpactSort.value = { ...DEFAULT_GLOBAL_INVOICE_IMPACT_SORT };
}

const IMPACT_REASON_LABELS: Record<string, string> = {
  invoice_voided: "原发票作废",
  duplicate_void: "重复作废",
  red_offset: "红字冲销",
  red_after_void: "作废后红冲",
  invoice_red_offset: "发票红冲",
  sales_return: "销货退回或折让",
  replacement_invoice_verified: "换开发票核验通过",
  invoice_reissued: "发票重开",
  allocation_reversed: "历史分配冲回"
};

function impactReasonLabel(code: string | null | undefined): string {
  const normalized = (code ?? "").trim();
  if (!normalized) return "历史发票变更影响";
  if (IMPACT_REASON_LABELS[normalized]) return IMPACT_REASON_LABELS[normalized];
  if (/[\u4e00-\u9fff]/u.test(normalized)) return normalized;
  return "历史发票变更影响";
}

const invoiceDirectionLabel = (direction: string | null) => {
  if (direction === "inbound") return "进项";
  if (direction === "outbound") return "销项";
  return "未标注";
};

const invoiceStatusLabel = (status: string) => {
  if (status === "active") return "有效";
  if (status === "voided") return "已作废";
  if (status === "red_offset") return "已红冲";
  return "历史状态";
};

function invoiceStatusTone(label: string): "success" | "danger" | "default" {
  if (label === "有效") return "success";
  if (label === "已作废" || label === "已红冲") return "danger";
  return "default";
}

function invoiceMobileFacts(row: GlobalInvoiceTableRow): JgMobileRecordFact[] {
  return [
    { key: "direction", label: "方向", value: row.directionLabel },
    { key: "issueDate", label: "开票日期", value: row.issueDate || "—", mono: true },
    { key: "allocations", label: "历史分配笔数", value: row.allocationCount }
  ];
}

function impactMobileFacts(row: GlobalInvoiceImpactTableRow): JgMobileRecordFact[] {
  return [
    { key: "reason", label: "触发原因", value: row.reasonLabel, fullWidth: true },
    { key: "createdAt", label: "记录时间", value: formatBeijingDateTime(row.createdAt), mono: true, fullWidth: true }
  ];
}

const normalizedKeyword = computed(() => keyword.value.trim().toLowerCase());

const invoiceRows = computed<GlobalInvoiceTableRow[]>(() =>
  globalInvoices.value
    .map((invoice) => ({
      id: invoice.id,
      sellerName: invoice.sellerName,
      identifier: invoice.invoiceNumber || invoice.externalIdentifier || invoice.invoiceCode || "未显示编号",
      issueDate: invoice.issueDate,
      directionLabel: invoiceDirectionLabel(invoice.direction),
      totalAmountCents: invoice.totalAmountCents,
      amountText: formatCentsDisplay(invoice.totalAmountCents),
      statusLabel: invoiceStatusLabel(invoice.status),
      allocationCountNumber: invoice.allocations.length,
      allocationCount: `${invoice.allocations.length} 笔`
    }))
    .filter((row) => {
      if (!normalizedKeyword.value) return true;
      return (
        row.sellerName.toLowerCase().includes(normalizedKeyword.value) ||
        row.identifier.toLowerCase().includes(normalizedKeyword.value)
      );
    })
);

const sortedInvoiceRows = computed(() =>
  sortGlobalInvoiceRows(invoiceRows.value, invoiceTablePrefs.sort.value)
);

const impactRows = computed<GlobalInvoiceImpactTableRow[]>(() =>
  evidenceRepairImpacts.value
    .map((impact) => ({
      id: impact.id,
      sellerName: impact.invalidatedInvoice?.sellerName ?? "历史原发票",
      identifier:
        impact.invalidatedInvoice?.invoiceNumber ||
        impact.invalidatedInvoice?.externalIdentifier ||
        impact.invalidatedInvoice?.invoiceCode ||
        "未显示编号",
      invalidatedAmountCents: impact.invalidatedAmountCents,
      invalidatedAmountText: formatCentsDisplay(impact.invalidatedAmountCents),
      reasonLabel: impactReasonLabel(impact.reasonCode),
      resolutionStatus: impact.resolution ? "已解决" : "待修复",
      createdAt: impact.createdAt
    }))
    .filter((row) => {
      if (!normalizedKeyword.value) return true;
      return (
        row.sellerName.toLowerCase().includes(normalizedKeyword.value) ||
        row.identifier.toLowerCase().includes(normalizedKeyword.value) ||
        row.reasonLabel.toLowerCase().includes(normalizedKeyword.value)
      );
    })
);

const sortedImpactRows = computed(() =>
  sortGlobalInvoiceImpactRows(impactRows.value, impactTablePrefs.sort.value)
);

const unresolvedImpactCount = computed(() => impactRows.value.filter((impact) => impact.resolutionStatus === "待修复").length);
const resolvedImpactCount = computed(() => impactRows.value.filter((impact) => impact.resolutionStatus === "已解决").length);

function clearKeyword() {
  keyword.value = "";
}

async function loadData() {
  loading.value = true;
  loadError.value = "";
  message.value = "";
  try {
    const capability = await fetchGlobalInvoiceCapabilities();
    canReadHistory.value = Boolean(capability.read || capability.create || capability.correct);
    if (!canReadHistory.value) {
      message.value = "当前账号无权查看历史全局发票记录。";
      return;
    }
    const [invoices, impacts] = await Promise.all([
      fetchGlobalInvoices(),
      fetchGlobalInvoiceEvidenceRepairImpacts()
    ]);
    globalInvoices.value = invoices;
    evidenceRepairImpacts.value = impacts;
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "加载历史全局发票记录失败");
  } finally {
    loading.value = false;
  }
}

onMounted(() => void loadData());
</script>

<template>
  <section class="global-invoice-workbench jg-responsive-flow">
    <JgPageHeader title="历史全局发票记录" />
    <t-alert
      theme="warning"
      title="旧版全局发票登记与清分分配写入口已停用"
      message="本页面仅保留历史全局发票与发票证据修复记录的只读查看与审计追溯，不再支持新增、分配、作废、红字、重开或修复写入。"
    />
    <t-alert
      v-if="message"
      theme="info"
      :message="message"
    />
    <div class="filter-strip">
      <t-input
        v-model="keyword"
        class="filter-strip__input"
        size="small"
        clearable
        aria-label="搜索销售方或发票编号"
        placeholder="搜索销售方名称或发票编号"
        @clear="clearKeyword"
      />
      <t-button
        v-if="normalizedKeyword"
        variant="text"
        size="small"
        @click="clearKeyword"
      >
        清除筛选
      </t-button>
    </div>
    <t-card
      title="历史全局发票清单"
      class="panel"
    >
      <JgResultState
        :loading="loading"
        :has-results="invoiceRows.length > 0"
        :error="loadError"
        :empty-title="normalizedKeyword ? '未找到匹配的历史全局发票记录' : '暂无历史全局发票记录'"
        :empty-description="normalizedKeyword ? '可尝试修改或清除搜索关键词后查看全部记录。' : '当前账号可见范围内没有历史全局发票记录。'"
        @retry="loadData"
      >
        <div
          v-if="isCompact"
          class="invoice-mobile-list"
        >
          <JgMobileRecordCard
            v-for="row in sortedInvoiceRows"
            :key="row.id"
            :title="row.sellerName"
            :code="row.identifier"
            :status-label="row.statusLabel"
            :status-tone="invoiceStatusTone(row.statusLabel)"
            :amount-cents="row.totalAmountCents"
            amount-label="价税合计"
            :facts="invoiceMobileFacts(row)"
          />
        </div>
        <JgLedgerTable
          v-else
          row-key="id"
          scroll-mode="viewport"
          :data="sortedInvoiceRows"
          :preferences="invoiceTablePrefs"
          :loading="loading"
          size="small"
          @sort-change="handleInvoiceSortChange"
          @reset-preferences="handleResetInvoicePreferences"
        >
          <template #amountText="{ row }">
            <span class="jg-money">{{ row.amountText }}</span>
          </template>
        </JgLedgerTable>
      </JgResultState>
    </t-card>
    <t-card
      title="历史发票证据修复状态"
      class="panel"
    >
      <section
        class="status-strip"
        aria-label="发票证据修复状态"
      >
        <JgStatusTag
          :label="`待修复 ${unresolvedImpactCount} 项`"
          tone="warning"
          :dot="false"
        />
        <JgStatusTag
          :label="`已解决 ${resolvedImpactCount} 项`"
          tone="success"
          :dot="false"
        />
      </section>
      <JgResultState
        :loading="loading"
        :has-results="impactRows.length > 0"
        :error="loadError"
        :empty-title="normalizedKeyword ? '未找到匹配的发票证据修复记录' : '暂无发票证据待修复记录'"
        :empty-description="normalizedKeyword ? '可尝试修改或清除搜索关键词后查看全部记录。' : '当前没有需要处理的发票证据修复影响记录。'"
        @retry="loadData"
      >
        <div
          v-if="isCompact"
          class="invoice-mobile-list"
        >
          <JgMobileRecordCard
            v-for="row in sortedImpactRows"
            :key="row.id"
            :title="row.sellerName"
            :code="row.identifier"
            :status-label="row.resolutionStatus"
            :status-tone="row.resolutionStatus === '已解决' ? 'success' : 'warning'"
            :risk="row.resolutionStatus === '待修复'"
            :amount-cents="row.invalidatedAmountCents"
            amount-label="受影响金额"
            :facts="impactMobileFacts(row)"
          />
        </div>
        <JgLedgerTable
          v-else
          row-key="id"
          scroll-mode="viewport"
          :data="sortedImpactRows"
          :preferences="impactTablePrefs"
          :loading="loading"
          size="small"
          @sort-change="handleImpactSortChange"
          @reset-preferences="handleResetImpactPreferences"
        >
          <template #invalidatedAmountText="{ row }">
            <span class="jg-money">{{ row.invalidatedAmountText }}</span>
          </template>
          <template #createdAt="{ row }">
            <span class="jg-mono-code">{{ formatBeijingDateTime(row.createdAt) }}</span>
          </template>
        </JgLedgerTable>
      </JgResultState>
    </t-card>
  </section>
</template>

<style scoped>
.global-invoice-workbench {
  display: grid;
  gap: var(--jg-space-lg);
  max-width: var(--jg-layout-detail-max-width);
}
.panel { min-width: 0; }
.filter-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}
.filter-strip__input {
  width: min(360px, 100%);
}
.status-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  margin-bottom: var(--jg-space-md);
  color: var(--jg-color-text-secondary);
}
.invoice-mobile-list { display: grid; gap: var(--jg-space-sm); min-width: 0; }
</style>
