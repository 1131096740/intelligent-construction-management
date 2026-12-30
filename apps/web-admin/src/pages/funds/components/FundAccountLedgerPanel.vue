<script setup lang="ts">
import { chinaDateTimeInput } from "@jiangkong/shared-domain";
import { computed, reactive, ref, watch } from "vue";
import type { TableSort } from "tdesign-vue-next";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  exportFundAccountLedgerExcel,
  type FundAccount,
  type FundAccountLedgerBusinessKindFilter,
  type FundAccountLedgerEntry
} from "../../../api/fund-account.api";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../../app/use-table-preferences";
import JgAmount from "../../../components/JgAmount.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgMobileRecordCard, {
  type JgMobileRecordFact,
  type JgMobileRecordParties
} from "../../../components/JgMobileRecordCard.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { JgLedgerSummaryCell } from "../../../components/jg-ledger-table.config";
import { usePersonnelMobile } from "../../organization/use-personnel-mobile";
import {
  collectAccountLedgerEntries,
  filterLedgerEntries,
  formatLedgerMoney,
  isLedgerReceiptEntry,
  LEDGER_BUSINESS_KIND_OPTIONS,
  LEDGER_DIRECTION_OPTIONS,
  parseYuanToTenThousandths,
  resolveLedgerBusinessKindLabel,
  resolveLedgerDetailActionLabel,
  resolveLedgerDetailPath,
  resolveLedgerKindTagTheme,
  summarizeLedgerEntries,
  type LedgerBusinessKindFilter
} from "../fund-account-ledger.helpers";
import {
  compareIsoTimestamp,
  parseTableSortContext,
  resolveNextDefaultDescSort,
  resolveOptionalAuthUserId
} from "../fund-table-sort.helpers";

const props = defineProps<{
  accounts: FundAccount[];
  projects: Array<{ id: string; name: string }>;
  selectedScopeKey: string;
  includeNonEffective: boolean;
  initialBusinessKindGroup?: LedgerBusinessKindFilter;
  initialDateFrom?: string;
  initialDateTo?: string;
  initialKeyword?: string;
}>();

const emit = defineEmits<{
  "update:selectedScopeKey": [scopeKey: string];
  "update:includeNonEffective": [value: boolean];
  "open-evidence": [registrationId: string];
  "open-review": [registrationId: string];
  "open-withdrawal": [registrationId: string];
  "open-draft-edit": [registrationId: string];
  "open-draft-abandon": [registrationId: string];
  "open-delegations": [];
  "open-detail": [detailPath: string];
  "open-transfers": [];
}>();

const mobile = usePersonnelMobile();
const expandedRowKeys = ref<string[]>([]);
const exporting = ref(false);
const exportError = ref("");

const localFilters = reactive<{
  dateFrom: string;
  dateTo: string;
  direction: "" | "inflow" | "outflow";
  businessKindGroup: LedgerBusinessKindFilter;
  keyword: string;
  includeOpeningIncluded: boolean;
}>({
  dateFrom: props.initialDateFrom ?? "",
  dateTo: props.initialDateTo ?? "",
  direction: "",
  businessKindGroup: props.initialBusinessKindGroup ?? "",
  keyword: props.initialKeyword ?? "",
  includeOpeningIncluded: false
});

watch(
  () => props.initialBusinessKindGroup,
  (next) => {
    if (next !== undefined) {
      localFilters.businessKindGroup = next;
    }
  }
);

watch(
  () => props.initialDateFrom,
  (next) => {
    if (next !== undefined) {
      localFilters.dateFrom = next;
    }
  }
);

watch(
  () => props.initialDateTo,
  (next) => {
    if (next !== undefined) {
      localFilters.dateTo = next;
    }
  }
);

watch(
  () => props.initialKeyword,
  (next) => {
    if (next !== undefined) {
      localFilters.keyword = next;
    }
  }
);

const allEntries = computed(() => collectAccountLedgerEntries(props.accounts, props.projects));

const nonEffectiveCount = computed(() =>
  allEntries.value.filter(entry =>
    (!props.selectedScopeKey || entry.scopeKey === props.selectedScopeKey)
    && (entry.status !== "confirmed" || (!entry.affectsBalance && !entry.includedInOpening))
  ).length
);

const openingIncludedCount = computed(() =>
  allEntries.value.filter(entry =>
    (!props.selectedScopeKey || entry.scopeKey === props.selectedScopeKey)
    && entry.includedInOpening
    && (entry.status === "confirmed" || props.includeNonEffective)
  ).length
);

const accountOptions = computed(() => [
  { label: "全部资金账户", value: "" },
  ...props.accounts.map(account => ({
    label: account.kind === "public_cash" ? "公共现金" : account.name,
    value: account.scopeKey
  }))
]);

const heldTransferNotice = computed(() => {
  const relevant = props.selectedScopeKey
    ? props.accounts.filter(account => account.scopeKey === props.selectedScopeKey)
    : props.accounts;
  const items = relevant
    .map(account => ({
      name: account.name,
      units: parseYuanToTenThousandths(account.heldTransferAmountYuan) ?? 0n,
      raw: account.heldTransferAmountYuan ?? "0.0000"
    }))
    .filter(item => item.units > 0n);
  if (!items.length) return "";
  const detail = items.map(item => `${item.name} ${formatLedgerMoney(item.raw)}`).join("、");
  return `当前含在途转款占用：${detail}（待收款方确认实收后记入正式流水；当前账户卡片余额已预先扣减该部分占用）。`;
});

const filteredEntries = computed(() =>
  filterLedgerEntries(allEntries.value, {
    scopeKey: props.selectedScopeKey,
    dateFrom: localFilters.dateFrom,
    dateTo: localFilters.dateTo,
    direction: localFilters.direction,
    businessKindGroup: localFilters.businessKindGroup,
    keyword: localFilters.keyword,
    includeNonEffective: props.includeNonEffective,
    includeOpeningIncluded: localFilters.includeOpeningIncluded
  })
);

const summary = computed(() => summarizeLedgerEntries(filteredEntries.value));

const DEFAULT_LEDGER_SORT: PersonalTableSort = {
  key: "recordedAt",
  direction: "desc"
};

const tableColumnDefs = computed<JgLedgerColumnDefinition<FundAccountLedgerEntry>[]>(() => [
  { key: "occurredDate", label: "业务日期", required: true, defaultWidth: props.selectedScopeKey ? 120 : 150, cellRole: "time", sortable: true },
  { key: "business", label: "类型 · 单号与原因", required: true, defaultWidth: 300, cellRole: "summary" },
  { key: "parties", label: "付款方 / 收款方", defaultWidth: 210, cellRole: "full-name" },
  { key: "change", label: "变动金额", defaultWidth: 140, cellRole: "money", align: "right", sortable: true },
  { key: "balance", label: "变动后余额", defaultWidth: 140, cellRole: "money", align: "right" },
  { key: "actor", label: "经办人", defaultWidth: 120, cellRole: "short" },
  { key: "recordedAt", label: "登记时间", defaultWidth: 165, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 175, cellRole: "actions", resizable: false }
]);

const tablePrefs = useTablePreferences<FundAccountLedgerEntry>({
  pageId: "fund-account-ledger",
  schemaVersion: 2,
  userId: () => resolveOptionalAuthUserId(),
  columns: tableColumnDefs,
  defaultSort: DEFAULT_LEDGER_SORT
});

let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_LEDGER_SORT };

function handleSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextDefaultDescSort(
    parseTableSortContext(context),
    lastEffectiveSort,
    DEFAULT_LEDGER_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_LEDGER_SORT };
}

function handleResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_LEDGER_SORT };
}

const sortedEntries = computed(() => {
  const activeSort = tablePrefs.sort.value ?? DEFAULT_LEDGER_SORT;
  // 默认按登记时间倒序时保留 filterLedgerEntries 的余额顺序（单账户按 sequenceOrder DESC，跨账户按 recordedAt DESC）
  if (activeSort.key === "recordedAt" && activeSort.direction === "desc") {
    return filteredEntries.value;
  }
  const factor = activeSort.direction === "asc" ? 1 : -1;
  return [...filteredEntries.value].sort((left, right) => {
    if (activeSort.key === "occurredDate") {
      const dateDiff = (left.occurredDate || "").localeCompare(right.occurredDate || "");
      return dateDiff !== 0 ? dateDiff * factor : (left.sequenceOrder - right.sequenceOrder) * factor;
    }
    if (activeSort.key === "change") {
      const leftUnits = parseYuanToTenThousandths(left.changeYuan ?? left.originalAmountYuan) ?? 0n;
      const rightUnits = parseYuanToTenThousandths(right.changeYuan ?? right.originalAmountYuan) ?? 0n;
      const diff = leftUnits < rightUnits ? -1 : leftUnits > rightUnits ? 1 : 0;
      return diff !== 0 ? diff * factor : (left.sequenceOrder - right.sequenceOrder) * factor;
    }
    const timeDiff = compareIsoTimestamp(left.recordedAt, right.recordedAt);
    return timeDiff !== 0 ? timeDiff * factor : (left.sequenceOrder - right.sequenceOrder) * factor;
  });
});

watch(tablePrefs.storageKey, () => {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_LEDGER_SORT };
});

watch(
  () => [props.selectedScopeKey, props.includeNonEffective, localFilters.direction, localFilters.businessKindGroup],
  () => {
    expandedRowKeys.value = [];
  }
);

function isExpanded(id: string): boolean {
  return expandedRowKeys.value.includes(id);
}

function toggleExpand(id: string) {
  if (isExpanded(id)) {
    expandedRowKeys.value = expandedRowKeys.value.filter(key => key !== id);
  } else {
    expandedRowKeys.value = [...expandedRowKeys.value, id];
  }
}

function onExpandChange(keys: Array<string | number>) {
  expandedRowKeys.value = keys.map(String);
}

function onScopeKeyChange(val: unknown) {
  emit("update:selectedScopeKey", String(val ?? ""));
}

function onIncludeNonEffectiveChange(val: unknown) {
  emit("update:includeNonEffective", Boolean(val));
}

function resetFilters() {
  emit("update:selectedScopeKey", "");
  emit("update:includeNonEffective", false);
  localFilters.dateFrom = "";
  localFilters.dateTo = "";
  localFilters.direction = "";
  localFilters.businessKindGroup = "";
  localFilters.keyword = "";
  localFilters.includeOpeningIncluded = false;
  exportError.value = "";
  expandedRowKeys.value = [];
}

async function exportExcel() {
  if (exporting.value) return;
  exporting.value = true;
  exportError.value = "";
  try {
    await exportFundAccountLedgerExcel({
      scopeKey: props.selectedScopeKey,
      dateFrom: localFilters.dateFrom,
      dateTo: localFilters.dateTo,
      direction: localFilters.direction,
      businessKindGroup: localFilters.businessKindGroup as FundAccountLedgerBusinessKindFilter,
      keyword: localFilters.keyword,
      includeNonEffective: props.includeNonEffective,
      includeOpeningIncluded: localFilters.includeOpeningIncluded
    });
  } catch (failure) {
    exportError.value = formatUnknownApiError(failure, "导出 Excel 对账单失败，请稍后重试");
  } finally {
    exporting.value = false;
  }
}

function kindTagTheme(entry: FundAccountLedgerEntry): "default" | "primary" | "success" | "warning" | "danger" {
  return resolveLedgerKindTagTheme(entry);
}

function changeAmountClass(entry: FundAccountLedgerEntry): string {
  if (!entry.affectsBalance) return "fund-ledger__amount fund-ledger__amount--muted";
  if (entry.businessKind === "opening") return "fund-ledger__amount fund-ledger__amount--muted";
  if (entry.direction === "inflow") return "fund-ledger__amount fund-ledger__amount--inflow";
  if (entry.direction === "outflow") return "fund-ledger__amount fund-ledger__amount--outflow";
  const units = parseYuanToTenThousandths(entry.changeYuan);
  if (units !== null && units > 0n) return "fund-ledger__amount fund-ledger__amount--inflow";
  if (units !== null && units < 0n) return "fund-ledger__amount fund-ledger__amount--outflow";
  return "fund-ledger__amount fund-ledger__amount--muted";
}

function changeAmountText(entry: FundAccountLedgerEntry): string {
  if (entry.includedInOpening) return "已含期初";
  if (!entry.affectsBalance) return entry.statusLabel;
  if (entry.businessKind === "opening") return "期初基线";
  if (entry.changeYuan === null) return "核对基线";
  return formatLedgerMoney(entry.changeYuan, { signed: true });
}

function originalAmountPrefix(entry: FundAccountLedgerEntry): string {
  if (
    entry.businessKind === "upward_remittance_reversal" ||
    entry.businessKind === "owner_direct_reversal" ||
    entry.businessKind === "principal_repayment_backfill_reversal" ||
    entry.businessKind === "bank_fee_reversal" ||
    entry.businessKind === "outbound_loan_disbursement_reversal" ||
    entry.businessKind === "outbound_loan_repayment_reversal"
  ) {
    return "原冲";
  }
  return isLedgerReceiptEntry(entry) ? "原收" : "原付";
}

function isPrincipalRepaymentBackfillEntry(entry: FundAccountLedgerEntry): boolean {
  return (
    entry.entrySource === "principal_repayment_backfill" ||
    entry.businessKind === "principal_repayment_backfill" ||
    entry.businessKind === "principal_repayment_backfill_reversal"
  );
}

function isBankFeeEntry(entry: FundAccountLedgerEntry): boolean {
  return (
    entry.entrySource === "bank_fee" ||
    entry.businessKind === "bank_fee" ||
    entry.businessKind === "bank_fee_reversal"
  );
}

function isOutboundLoanEntry(entry: FundAccountLedgerEntry): boolean {
  return (
    entry.entrySource === "outbound_loan" ||
    entry.entrySource === "outbound_loan_repayment" ||
    entry.businessKind === "outbound_loan_disbursement" ||
    entry.businessKind === "outbound_loan_disbursement_reversal" ||
    entry.businessKind === "outbound_loan_repayment" ||
    entry.businessKind === "outbound_loan_repayment_reversal"
  );
}

function hasThirdPartyPayeeNote(entry: FundAccountLedgerEntry): boolean {
  return (
    entry.summary.includes("原出资方指定代收") ||
    entry.payeeName.includes("原出资方指定代收") ||
    entry.payerName.includes("原出资方指定代收")
  );
}

function hasThirdPartyPayerNote(entry: FundAccountLedgerEntry): boolean {
  return (
    entry.summary.includes("第三方代还") ||
    entry.payerName.includes("第三方代还") ||
    entry.payeeName.includes("第三方代还")
  );
}

function ledgerRowPrimaryText(entry: FundAccountLedgerEntry): string {
  if (isPrincipalRepaymentBackfillEntry(entry) || isBankFeeEntry(entry) || isOutboundLoanEntry(entry)) {
    return entry.summary || entry.reason;
  }
  return entry.reason || entry.summary;
}

function formatBeijingTime(iso: string | null): string {
  if (!iso) return "—";
  return chinaDateTimeInput(new Date(iso));
}

function sourceChangeText(changeYuan: string, isBaseline: boolean): string {
  if (isBaseline) return formatLedgerMoney(changeYuan);
  return formatLedgerMoney(changeYuan, { signed: true });
}

function sourceChangeClass(changeYuan: string, isBaseline: boolean): string {
  if (isBaseline) return "fund-ledger__source-amount";
  const units = parseYuanToTenThousandths(changeYuan);
  if (units !== null && units > 0n) return "fund-ledger__source-amount fund-ledger__amount--inflow";
  if (units !== null && units < 0n) return "fund-ledger__source-amount fund-ledger__amount--outflow";
  return "fund-ledger__source-amount";
}

function mobileChangeAmountTone(entry: FundAccountLedgerEntry): "inflow" | "outflow" | "neutral" {
  if (!entry.affectsBalance || entry.businessKind === "opening") return "neutral";
  if (entry.direction === "inflow") return "inflow";
  if (entry.direction === "outflow") return "outflow";
  const units = parseYuanToTenThousandths(entry.changeYuan);
  if (units !== null && units > 0n) return "inflow";
  if (units !== null && units < 0n) return "outflow";
  return "neutral";
}

function mobileChangeAmountPrefix(entry: FundAccountLedgerEntry): string {
  const units = parseYuanToTenThousandths(entry.changeYuan);
  if (units !== null && units > 0n) return "+¥";
  return "¥";
}

function hasMobileNumericChangeAmount(entry: FundAccountLedgerEntry): boolean {
  return (
    entry.affectsBalance &&
    !entry.includedInOpening &&
    entry.businessKind !== "opening" &&
    entry.changeYuan !== null &&
    parseYuanToTenThousandths(entry.changeYuan) !== null
  );
}

function mobileLedgerParties(entry: FundAccountLedgerEntry): JgMobileRecordParties | null {
  if (!entry.payerName && !entry.payeeName) return null;
  return {
    payerName: entry.payerName,
    payeeName: entry.payeeName,
    payerLabel: "付款方",
    payeeLabel: "收款方"
  };
}

function mobileLedgerFacts(entry: FundAccountLedgerEntry): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "date", label: "业务日期", value: entry.occurredDate, mono: true },
    { key: "actor", label: "经办人", value: entry.actorName }
  ];
  if (entry.affectsBalance && entry.balanceAfterYuan !== null) {
    facts.push({
      key: "balance",
      label: "变动后余额",
      amount: entry.balanceAfterYuan
    });
  } else if (entry.includedInOpening && entry.originalAmountYuan) {
    facts.push({
      key: "original",
      label: `${originalAmountPrefix(entry)}金额`,
      amount: entry.originalAmountYuan
    });
  } else if (entry.status === "pending_review" && entry.balanceAfterYuan !== null) {
    facts.push({
      key: "pending-balance",
      label: "拟核对余额",
      amount: entry.balanceAfterYuan
    });
  }
  facts.push({
    key: "status",
    label: "状态",
    value: entry.statusLabel
  });
  return facts;
}
</script>

<template>
  <section
    class="fund-ledger"
    aria-label="登记流水与核对记录"
  >
    <t-alert
      v-if="heldTransferNotice"
      theme="warning"
      :message="heldTransferNotice"
    >
      <template #operation>
        <t-button
          variant="text"
          size="small"
          @click="emit('open-transfers')"
        >
          查看资金转款
        </t-button>
      </template>
    </t-alert>

    <div
      class="fund-ledger__filters"
      aria-label="资金明细筛选"
    >
      <div class="fund-ledger__filter-row">
        <t-select
          :model-value="selectedScopeKey"
          :options="accountOptions"
          placeholder="选择资金账户"
          aria-label="筛选资金账户"
          class="fund-ledger__filter-account"
          @update:model-value="onScopeKeyChange"
        />
        <t-date-picker
          v-model="localFilters.dateFrom"
          value-type="YYYY-MM-DD"
          placeholder="开始日期"
          clearable
          class="fund-ledger__filter-date"
        />
        <t-date-picker
          v-model="localFilters.dateTo"
          value-type="YYYY-MM-DD"
          placeholder="结束日期"
          clearable
          class="fund-ledger__filter-date"
        />
        <t-select
          v-model="localFilters.direction"
          :options="LEDGER_DIRECTION_OPTIONS"
          placeholder="收支方向"
          aria-label="筛选收支方向"
          class="fund-ledger__filter-direction"
        />
        <t-select
          v-model="localFilters.businessKindGroup"
          :options="LEDGER_BUSINESS_KIND_OPTIONS"
          placeholder="业务类型"
          aria-label="筛选业务类型"
          class="fund-ledger__filter-kind"
        />
        <t-input
          v-model="localFilters.keyword"
          clearable
          placeholder="搜单号、收款方、项目、原因"
          aria-label="关键词搜索流水"
          class="fund-ledger__filter-keyword"
        />
        <div class="fund-ledger__filter-actions">
          <t-button
            variant="outline"
            size="small"
            @click="resetFilters"
          >
            重置
          </t-button>
          <t-button
            theme="primary"
            variant="outline"
            size="small"
            :loading="exporting"
            :disabled="exporting || filteredEntries.length === 0"
            @click="exportExcel"
          >
            导出 Excel（.xlsx）
          </t-button>
        </div>
      </div>

      <t-alert
        v-if="exportError"
        theme="warning"
        :message="exportError"
      />

      <div class="fund-ledger__toggle-row">
        <t-checkbox
          :model-value="includeNonEffective"
          @update:model-value="onIncludeNonEffectiveChange"
        >
          显示未生效核对记录（待复核/退回/撤回{{ nonEffectiveCount > 0 ? ` · ${nonEffectiveCount} 条` : '' }}）
        </t-checkbox>
        <t-checkbox
          v-if="openingIncludedCount > 0 || localFilters.includeOpeningIncluded"
          v-model="localFilters.includeOpeningIncluded"
        >
          显示已含当前核对余额的历史收支单据（不动余额 · {{ openingIncludedCount }} 条）
        </t-checkbox>
      </div>
    </div>

    <div
      class="fund-ledger__summary"
      aria-label="当前筛选收支汇总"
    >
      <div class="fund-ledger__summary-item">
        <span>筛选记录</span>
        <strong>{{ summary.totalCount }} 笔</strong>
      </div>
      <div class="fund-ledger__summary-item">
        <span>业务总入账</span>
        <strong class="fund-ledger__amount fund-ledger__amount--inflow">+{{ formatLedgerMoney(summary.inflowYuan) }}</strong>
      </div>
      <div class="fund-ledger__summary-item">
        <span>业务总出账</span>
        <strong class="fund-ledger__amount fund-ledger__amount--outflow">-{{ formatLedgerMoney(summary.outflowYuan) }}</strong>
      </div>
      <div class="fund-ledger__summary-item">
        <span>业务净变动</span>
        <strong
          :class="summary.netSign === 'positive'
            ? 'fund-ledger__amount fund-ledger__amount--inflow'
            : summary.netSign === 'negative'
              ? 'fund-ledger__amount fund-ledger__amount--outflow'
              : 'fund-ledger__amount'"
        >
          {{ formatLedgerMoney(summary.netYuan, { signed: true }) }}
        </strong>
      </div>
      <span class="fund-ledger__summary-note">
        收支小计仅统计有效业务进出，不含期初登记与余额更正；混看全部账户时，每行余额仍显示该笔所属账户当时余额。
      </span>
    </div>

    <t-empty
      v-if="filteredEntries.length === 0"
      description="当前筛选条件下尚无符合的资金明细；可放宽筛选条件或先完成账户期初核对登记。"
    />

    <JgLedgerTable
      v-else-if="!mobile"
      class="fund-ledger__table-wrap"
      row-key="id"
      scroll-mode="viewport"
      :data="sortedEntries"
      :preferences="tablePrefs"
      :expanded-row-keys="expandedRowKeys"
      :expand-icon="false"
      size="medium"
      bordered
      hover
      @expand-change="onExpandChange"
      @sort-change="handleSortChange"
      @reset-preferences="handleResetPreferences"
    >
      <template #toolbar-left>
        <span class="fund-ledger__sub">共 {{ sortedEntries.length }} 条资金明细</span>
      </template>
      <template #occurredDate="{ row }">
        <div class="fund-ledger__cell-stack">
          <strong class="fund-ledger__date jg-mono-code">{{ row.occurredDate }}</strong>
          <span
            v-if="!selectedScopeKey"
            class="fund-ledger__sub"
          >{{ row.accountName }}</span>
        </div>
      </template>

      <template #business="{ row }">
        <div class="fund-ledger__cell-stack">
          <div class="fund-ledger__business-head">
            <JgStatusTag
              :label="resolveLedgerBusinessKindLabel(row)"
              :tone="kindTagTheme(row)"
              size="small"
            />
            <JgStatusTag
              v-if="!row.affectsBalance"
              :label="row.statusLabel"
              :tone="row.status === 'pending_review' ? 'warning' : 'default'"
              size="small"
            />
            <JgStatusTag
              v-if="hasThirdPartyPayeeNote(row)"
              label="第三方代收"
              tone="warning"
              size="small"
            />
            <JgStatusTag
              v-if="hasThirdPartyPayerNote(row)"
              label="第三方代还"
              tone="warning"
              size="small"
            />
            <span
              v-if="row.businessCode"
              class="fund-ledger__code jg-mono-code"
            >{{ row.businessCode }}</span>
            <span
              v-if="row.projectName"
              class="fund-ledger__project"
            >{{ row.projectName }}</span>
          </div>
          <JgLedgerSummaryCell :text="ledgerRowPrimaryText(row) || '—'" />
          <p
            v-if="(isPrincipalRepaymentBackfillEntry(row) || isBankFeeEntry(row) || isOutboundLoanEntry(row)) && row.reason && row.reason !== row.summary"
            class="fund-ledger__sub"
          >
            {{ row.reason }}
          </p>
        </div>
      </template>

      <template #parties="{ row }">
        <div class="fund-ledger__cell-stack">
          <span class="fund-ledger__party"><em>付</em> {{ row.payerName }}</span>
          <span class="fund-ledger__party"><em>收</em> {{ row.payeeName }}</span>
        </div>
      </template>

      <template #change="{ row }">
        <div class="fund-ledger__cell-stack fund-ledger__cell-stack--right">
          <strong :class="changeAmountClass(row)">{{ changeAmountText(row) }}</strong>
          <span
            v-if="row.includedInOpening && row.originalAmountYuan"
            class="fund-ledger__sub"
          >{{ originalAmountPrefix(row) }} {{ formatLedgerMoney(row.originalAmountYuan) }}</span>
        </div>
      </template>

      <template #balance="{ row }">
        <div class="fund-ledger__cell-stack fund-ledger__cell-stack--right">
          <strong
            v-if="row.affectsBalance"
            class="fund-ledger__balance"
          >{{ formatLedgerMoney(row.balanceAfterYuan) }}</strong>
          <span
            v-else-if="row.status === 'pending_review' && row.balanceAfterYuan !== null"
            class="fund-ledger__sub"
          >拟核对 {{ formatLedgerMoney(row.balanceAfterYuan) }}</span>
          <span
            v-else
            class="fund-ledger__sub"
          >不动余额</span>
        </div>
      </template>

      <template #actor="{ row }">
        <span class="fund-ledger__actor">{{ row.actorName }}</span>
      </template>

      <template #recordedAt="{ row }">
        <span class="jg-mono-code">{{ formatBeijingTime(row.recordedAt) }}</span>
      </template>

      <template #actions="{ row }">
        <div class="fund-ledger__row-actions">
          <t-button
            variant="text"
            size="small"
            @click="toggleExpand(row.id)"
          >
            {{ isExpanded(row.id) ? '收起' : '明细/凭据' }}
          </t-button>
          <t-button
            v-if="resolveLedgerDetailPath(row)?.startsWith('/资金账户?tab=')"
            variant="text"
            theme="primary"
            size="small"
            @click="emit('open-detail', resolveLedgerDetailPath(row)!)"
          >
            {{ resolveLedgerDetailActionLabel(row) }}
          </t-button>
          <JgBusinessRecordLink
            v-else-if="resolveLedgerDetailPath(row)"
            :to="resolveLedgerDetailPath(row)!"
            :label="resolveLedgerDetailActionLabel(row)"
            :new-tab="true"
          />
          <t-button
            v-if="row.canConfirm && row.registrationId"
            theme="primary"
            size="small"
            @click="emit('open-review', row.registrationId)"
          >
            复核余额更正
          </t-button>
          <t-button
            v-if="row.canWithdraw && row.registrationId"
            variant="outline"
            size="small"
            @click="emit('open-withdrawal', row.registrationId)"
          >
            撤回本次更正
          </t-button>
          <t-button
            v-if="row.canEditDraft && row.registrationId"
            theme="primary"
            variant="outline"
            size="small"
            @click="emit('open-draft-edit', row.registrationId)"
          >
            编辑草稿 / 重提
          </t-button>
          <t-button
            v-if="row.canAbandon && row.registrationId"
            theme="danger"
            variant="text"
            size="small"
            @click="emit('open-draft-abandon', row.registrationId)"
          >
            放弃草稿
          </t-button>
        </div>
      </template>

      <template #expandedRow="{ row }">
        <div class="fund-ledger__expanded">
          <div class="fund-ledger__expanded-grid">
            <div class="fund-ledger__expanded-block">
              <h4>业务与核对信息</h4>
              <dl class="fund-ledger__kv">
                <div><dt>账户</dt><dd>{{ row.accountName }}</dd></div>
                <div><dt>业务摘要</dt><dd>{{ row.summary }}</dd></div>
                <div v-if="row.evidenceReference"><dt>核对依据</dt><dd>{{ row.evidenceReference }}</dd></div>
                <div v-if="row.reconciliationNote"><dt>核对说明</dt><dd>{{ row.reconciliationNote }}</dd></div>
                <div><dt>登记人</dt><dd>{{ row.actorName }}</dd></div>
                <div v-if="row.confirmedByName"><dt>核对 / 复核人</dt><dd>{{ row.confirmedByName }}</dd></div>
                <div><dt>登记时间（北京）</dt><dd class="jg-mono-code">{{ formatBeijingTime(row.recordedAt) }}</dd></div>
                <div v-if="row.reviewNote"><dt>复核结论</dt><dd>{{ row.reviewNote }}</dd></div>
                <div v-if="row.closeReason"><dt>{{ row.status === 'returned' ? '退回' : row.status === 'abandoned' ? '放弃' : '撤回' }}原因</dt><dd>{{ row.closeReason }}{{ row.closedByName ? `（处理人：${row.closedByName}）` : '' }}</dd></div>
              </dl>
            </div>

            <div class="fund-ledger__expanded-block">
              <h4>{{ row.businessKind === 'opening' || row.businessKind === 'correction' ? '本次登记来源构成' : '动用的资金来源与项目池' }}</h4>
              <ul
                v-if="row.sourceChanges.length"
                class="fund-ledger__source-list"
              >
                <li
                  v-for="(source, index) in row.sourceChanges"
                  :key="index"
                  class="fund-ledger__source-item"
                >
                  <span>{{ source.sourceStatus === 'known' ? source.sourceName : '出资方待核对' }} · {{ source.projectName }}</span>
                  <strong :class="sourceChangeClass(source.changeYuan, row.businessKind === 'opening' || row.businessKind === 'correction')">
                    {{ sourceChangeText(source.changeYuan, row.businessKind === 'opening' || row.businessKind === 'correction') }}
                  </strong>
                </li>
              </ul>
              <p
                v-else
                class="fund-ledger__sub"
              >
                本次未列明来源分摊明细。
              </p>
            </div>
          </div>

          <div class="fund-ledger__expanded-actions">
            <t-button
              v-if="row.registrationId"
              variant="outline"
              size="small"
              @click="emit('open-evidence', row.registrationId)"
            >
              查看核对及签批凭据
            </t-button>
            <t-button
              v-if="row.canConfirm"
              variant="text"
              size="small"
              @click="emit('open-delegations')"
            >
              临时委托复核
            </t-button>
            <t-button
              v-if="resolveLedgerDetailPath(row)?.startsWith('/资金账户?tab=')"
              theme="primary"
              variant="outline"
              size="small"
              @click="emit('open-detail', resolveLedgerDetailPath(row)!)"
            >
              {{ resolveLedgerDetailActionLabel(row) }}
            </t-button>
            <JgBusinessRecordLink
              v-else-if="resolveLedgerDetailPath(row)"
              :to="resolveLedgerDetailPath(row)!"
              appearance="button-outline"
              size="small"
              :label="resolveLedgerDetailActionLabel(row)"
              :new-tab="true"
            />
          </div>
        </div>
      </template>
    </JgLedgerTable>

    <div
      v-else
      class="fund-ledger__mobile-list"
    >
      <JgMobileRecordCard
        v-for="row in sortedEntries"
        :key="row.id"
        :title="ledgerRowPrimaryText(row) || resolveLedgerBusinessKindLabel(row)"
        :code="[row.accountName, row.businessCode].filter(Boolean).join(' · ') || row.occurredDate"
        :subtitle="row.projectName ? `项目：${row.projectName}` : undefined"
        :status-label="resolveLedgerBusinessKindLabel(row)"
        :status-tone="kindTagTheme(row)"
        :parties="mobileLedgerParties(row)"
        :facts="mobileLedgerFacts(row)"
        :footer-meta="`登记 ${formatBeijingTime(row.recordedAt)}`"
      >
        <template #tags>
          <JgStatusTag
            v-if="!row.affectsBalance"
            :label="row.statusLabel"
            :tone="row.status === 'pending_review' ? 'warning' : 'default'"
            size="small"
          />
          <JgStatusTag
            v-if="hasThirdPartyPayeeNote(row)"
            label="第三方代收"
            tone="warning"
            size="small"
          />
          <JgStatusTag
            v-if="hasThirdPartyPayerNote(row)"
            label="第三方代还"
            tone="warning"
            size="small"
          />
        </template>

        <template #amount>
          <div class="fund-ledger__mobile-head">
            <JgAmount
              v-if="hasMobileNumericChangeAmount(row)"
              :value="row.changeYuan"
              :prefix="mobileChangeAmountPrefix(row)"
              :tone="mobileChangeAmountTone(row)"
              size="summary"
              align="left"
            />
            <strong
              v-else
              :class="changeAmountClass(row)"
            >{{ changeAmountText(row) }}</strong>
            <span
              v-if="row.affectsBalance && row.balanceAfterYuan !== null"
              class="fund-ledger__sub"
            >
              余 <JgAmount :value="row.balanceAfterYuan" align="left" />
            </span>
            <span
              v-else-if="row.includedInOpening && row.originalAmountYuan"
              class="fund-ledger__sub"
            >
              {{ originalAmountPrefix(row) }} <JgAmount :value="row.originalAmountYuan" align="left" /> · 不动余额
            </span>
          </div>
        </template>

        <template #extra>
          <p
            v-if="isPrincipalRepaymentBackfillEntry(row) && row.reason && row.reason !== row.summary"
            class="fund-ledger__sub"
          >
            {{ row.reason }}
          </p>
          <div
            v-if="isExpanded(row.id)"
            class="fund-ledger__expanded fund-ledger__expanded--mobile"
          >
            <p v-if="row.evidenceReference">核对依据：{{ row.evidenceReference }}</p>
            <p v-if="row.reconciliationNote">核对说明：{{ row.reconciliationNote }}</p>
            <p>登记时间（北京）：{{ formatBeijingTime(row.recordedAt) }}</p>
            <ul
              v-if="row.sourceChanges.length"
              class="fund-ledger__source-list"
            >
              <li
                v-for="(source, index) in row.sourceChanges"
                :key="index"
                class="fund-ledger__source-item"
              >
                <span>{{ source.sourceStatus === 'known' ? source.sourceName : '出资方待核对' }} · {{ source.projectName }}</span>
                <strong :class="sourceChangeClass(source.changeYuan, row.businessKind === 'opening' || row.businessKind === 'correction')">
                  {{ sourceChangeText(source.changeYuan, row.businessKind === 'opening' || row.businessKind === 'correction') }}
                </strong>
              </li>
            </ul>
            <div class="fund-ledger__expanded-actions">
              <t-button
                v-if="row.registrationId"
                variant="outline"
                size="small"
                @click="emit('open-evidence', row.registrationId)"
              >
                查看核对及签批凭据
              </t-button>
            </div>
          </div>
        </template>

        <template #actions>
          <t-button
            variant="text"
            size="small"
            @click="toggleExpand(row.id)"
          >
            {{ isExpanded(row.id) ? '收起明细' : '明细/凭据' }}
          </t-button>
          <t-button
            v-if="resolveLedgerDetailPath(row)?.startsWith('/资金账户?tab=')"
            variant="text"
            theme="primary"
            size="small"
            @click="emit('open-detail', resolveLedgerDetailPath(row)!)"
          >
            {{ resolveLedgerDetailActionLabel(row) }}
          </t-button>
          <JgBusinessRecordLink
            v-else-if="resolveLedgerDetailPath(row)"
            :to="resolveLedgerDetailPath(row)!"
            :label="resolveLedgerDetailActionLabel(row)"
            :new-tab="true"
          />
          <t-button
            v-if="row.canConfirm && row.registrationId"
            theme="primary"
            size="small"
            @click="emit('open-review', row.registrationId)"
          >
            复核余额更正
          </t-button>
          <t-button
            v-if="row.canWithdraw && row.registrationId"
            variant="outline"
            size="small"
            @click="emit('open-withdrawal', row.registrationId)"
          >
            撤回本次更正
          </t-button>
          <t-button
            v-if="row.canEditDraft && row.registrationId"
            theme="primary"
            variant="outline"
            size="small"
            @click="emit('open-draft-edit', row.registrationId)"
          >
            编辑草稿 / 重提
          </t-button>
          <t-button
            v-if="row.canAbandon && row.registrationId"
            theme="danger"
            variant="text"
            size="small"
            @click="emit('open-draft-abandon', row.registrationId)"
          >
            放弃草稿
          </t-button>
        </template>
      </JgMobileRecordCard>
    </div>
  </section>
</template>

<style scoped>
.fund-ledger {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.fund-ledger__filters {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
  min-width: 0;
}

.fund-ledger__filter-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.fund-ledger__filter-account {
  flex: 0 1 176px;
  width: 176px;
  max-width: 100%;
}

.fund-ledger__filter-date {
  flex: 0 1 164px;
  width: 164px;
  max-width: 100%;
}

.fund-ledger__filter-direction {
  flex: 0 1 152px;
  width: 152px;
  max-width: 100%;
}

.fund-ledger__filter-kind {
  flex: 0 1 186px;
  width: 186px;
  max-width: 100%;
}

.fund-ledger__filter-keyword {
  flex: 1 1 200px;
  min-width: 180px;
}

.fund-ledger__filter-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  margin-inline-start: auto;
}

.fund-ledger__toggle-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.fund-ledger__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md) var(--jg-space-lg);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}

.fund-ledger__summary-item {
  display: flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
}

.fund-ledger__summary-item span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.fund-ledger__summary-item strong {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.fund-ledger__summary-note {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  margin-inline-start: auto;
}

.fund-ledger__table-wrap {
  min-width: 0;
}

.fund-ledger__cell-stack {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.fund-ledger__cell-stack--right {
  justify-items: end;
}

.fund-ledger__date {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-primary);
  white-space: nowrap;
}

.fund-ledger__business-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.fund-ledger__code {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.fund-ledger__project {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-medium);
}

.fund-ledger__reason {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.fund-ledger__party {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.fund-ledger__party em {
  font-style: normal;
  color: var(--jg-color-text-tertiary);
  margin-inline-end: 2px;
}

.fund-ledger__sub {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.fund-ledger__amount {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-bold);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.fund-ledger__amount--inflow {
  color: var(--jg-color-success);
}

.fund-ledger__amount--outflow {
  color: var(--jg-color-danger);
}

.fund-ledger__amount--muted {
  color: var(--jg-color-text-tertiary);
  font-weight: var(--jg-font-weight-medium);
}

.fund-ledger__balance {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.fund-ledger__actor {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.fund-ledger__row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.fund-ledger__expanded {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-subtle);
}

.fund-ledger__expanded-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
  gap: var(--jg-space-md);
}

.fund-ledger__expanded-block {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}

.fund-ledger__expanded-block h4 {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-secondary);
}

.fund-ledger__kv {
  margin: 0;
  display: grid;
  gap: var(--jg-space-xs);
}

.fund-ledger__kv > div {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
}

.fund-ledger__kv dt {
  color: var(--jg-color-text-tertiary);
  min-width: 96px;
}

.fund-ledger__kv dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  flex: 1 1 160px;
  overflow-wrap: anywhere;
}

.fund-ledger__source-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: var(--jg-space-xs);
}

.fund-ledger__source-item {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-xs) 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-primary);
}

.fund-ledger__source-item:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.fund-ledger__source-amount {
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.fund-ledger__expanded-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.fund-ledger__mobile-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.fund-ledger__mobile-card {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.fund-ledger__mobile-head,
.fund-ledger__mobile-subhead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.fund-ledger__mobile-subhead {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.fund-ledger__mobile-parties {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.fund-ledger__expanded--mobile p {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

@media (max-width: 767px) {
  .fund-ledger__filter-account,
  .fund-ledger__filter-date,
  .fund-ledger__filter-direction,
  .fund-ledger__filter-kind,
  .fund-ledger__filter-keyword {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
  }

  .fund-ledger__filter-actions {
    width: 100%;
    margin-inline-start: 0;
  }
}
</style>
