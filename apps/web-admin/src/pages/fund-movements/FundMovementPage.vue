<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import type { TableSort } from "tdesign-vue-next";

import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../components/ApprovalWithdrawDialog.vue";
import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { formatUnknownApiError } from "../../api/error-message";
import {
  abandonFundMovement,
  fetchFundMovements,
  submitFundMovement,
  withdrawFundMovement,
  type FundMovementKind,
  type FundMovementListItem
} from "../../api/fund-movement.api";
import { toastSuccess } from "../../lib/feedback-toast";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import { formatCentsDisplay } from "../../lib/money";
import { formatBeijingDateTime } from "../../lib/date-display";
import { isSafeInternalHref } from "../../lib/new-tab-navigation";
import { getActivePinia } from "pinia";
import { useAuthStore } from "../../auth/auth.store";

function resolveOptionalAuthUserId(): string | null {
  if (!getActivePinia()) return null;
  try {
    return useAuthStore().user?.id ?? null;
  } catch {
    return null;
  }
}

function parseTableSortContext(
  context?: TableSort | { sortBy?: string; descending?: boolean } | null
): PersonalTableSort | null {
  if (!context) return null;
  const candidate = Array.isArray(context) ? context[0] : context;
  if (!candidate || typeof candidate !== "object" || !("sortBy" in candidate)) return null;
  if (typeof candidate.sortBy !== "string" || !candidate.sortBy) return null;
  return { key: candidate.sortBy, direction: candidate.descending ? "desc" : "asc" };
}

function resolveNextDefaultDescSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null,
  defaultSort: PersonalTableSort
): PersonalTableSort {
  if (incomingSort) return { ...incomingSort };
  const prev = previousSort ?? defaultSort;
  if (prev.key === defaultSort.key && prev.direction === "desc") {
    return { key: defaultSort.key, direction: "asc" };
  }
  return { ...defaultSort };
}

function compareIsoTimestamp(left: string | null | undefined, right: string | null | undefined): number {
  const leftMs = left ? Date.parse(left) : Number.NaN;
  const rightMs = right ? Date.parse(right) : Number.NaN;
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs)) return leftMs - rightMs;
  if (Number.isFinite(leftMs)) return 1;
  if (Number.isFinite(rightMs)) return -1;
  return (left ?? "").localeCompare(right ?? "");
}

function compareBigIntCents(left: string | null | undefined, right: string | null | undefined): number {
  try {
    const a = BigInt((left ?? "0").trim() || "0");
    const b = BigInt((right ?? "0").trim() || "0");
    return a < b ? -1 : a > b ? 1 : 0;
  } catch {
    return (left ?? "").localeCompare(right ?? "");
  }
}

const route = useRoute();
const rows = ref<FundMovementListItem[]>([]);
const selectedMovement = ref<FundMovementListItem | null>(null);
const loading = ref(false);
const actionLoading = ref(false);
const withdrawDialogVisible = ref(false);
const withdrawTarget = ref<FundMovementListItem | null>(null);
const withdrawError = ref("");
const isCompact = useCompactViewport();
const errorMessage = ref("");

const keyword = ref("");
const kindFilter = ref<FundMovementKind | "">("");
const statusFilter = ref("");
const projectFilter = ref(typeof route.query.project === "string" ? route.query.project : "");

const kindLabels: Record<FundMovementKind, string> = {
  cross_project_payment: "跨项目支付",
  same_project_company_transfer: "同项目公司持有调拨",
  temporary_project_fund_use: "临时使用项目资金",
  temporary_project_fund_return: "归还临时使用资金",
  company_advance: "公司为项目垫资",
  company_advance_recovery: "收回项目垫资",
  profit_distribution_execution: "利润分配执行"
};
const statusLabels: Record<string, string> = {
  draft: "草稿",
  submitted: "待确认",
  review_returned: "已退回",
  confirmed: "已确认"
};

const kindOptions = [
  { label: "全部用途", value: "" },
  ...Object.entries(kindLabels).map(([value, label]) => ({ value, label }))
];

const statusOptions = [
  { label: "全部状态", value: "" },
  ...Object.entries(statusLabels).map(([value, label]) => ({ value, label }))
];

const DEFAULT_MOVEMENT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const MOVEMENT_COLUMNS: JgLedgerColumnDefinition<FundMovementListItem>[] = [
  { key: "sourceDocumentCode", label: "来源单号", required: true, defaultWidth: 175, cellRole: "code" },
  { key: "kind", label: "资金用途", required: true, defaultWidth: 165, cellRole: "short" },
  { key: "projects", label: "来源 / 受益项目", defaultWidth: 250, cellRole: "full-name" },
  { key: "companies", label: "来源 / 受益公司", defaultWidth: 230, cellRole: "full-name" },
  { key: "reasonSummary", label: "事由摘要", defaultWidth: 250, cellRole: "summary" },
  { key: "paymentAmountCents", label: "金额（元）", defaultWidth: 165, cellRole: "money", align: "right", sortable: true },
  { key: "handlerName", label: "经办人", defaultWidth: 120, cellRole: "short" },
  { key: "repayment", label: "已有往来及归还", defaultWidth: 230, cellRole: "full-name" },
  { key: "legs", label: "分腿数", defaultVisible: false, defaultWidth: 96, cellRole: "short" },
  { key: "status", label: "状态", defaultWidth: 105, cellRole: "short" },
  { key: "createdAt", label: "提交时间", defaultWidth: 165, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 145, cellRole: "actions", resizable: false }
];

const tablePrefs = useTablePreferences<FundMovementListItem>({
  pageId: "fund-movement-ledger",
  schemaVersion: 2,
  userId: () => resolveOptionalAuthUserId(),
  columns: MOVEMENT_COLUMNS,
  defaultSort: DEFAULT_MOVEMENT_SORT
});

let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_MOVEMENT_SORT };

function handleSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextDefaultDescSort(
    parseTableSortContext(context),
    lastEffectiveSort,
    DEFAULT_MOVEMENT_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_MOVEMENT_SORT };
}

function handleResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_MOVEMENT_SORT };
}

watch(tablePrefs.storageKey, () => {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_MOVEMENT_SORT };
});

function amount(value: string) {
  return formatCentsDisplay(value);
}
function kindLabel(kind: string) {
  return kindLabels[kind as FundMovementKind] ?? "资金移动";
}
function statusLabelOf(row: FundMovementListItem): string {
  if (row.isAbandoned) return "已放弃";
  return statusLabels[row.status] ?? "待处理";
}
function statusTone(status: string, isAbandoned = false) {
  if (isAbandoned) return "default" as const;
  return status === "confirmed" ? "success" as const : status === "review_returned" ? "warning" as const : "default" as const;
}
function dateTime(value: string) {
  return formatBeijingDateTime(value);
}
function sourceProjectText(row: FundMovementListItem): string {
  return row.sourceProjectName?.trim() || "未登记项目";
}
function beneficiaryProjectText(row: FundMovementListItem): string {
  return row.beneficiaryProjectName?.trim() || "未登记项目";
}
function isSameProject(row: FundMovementListItem): boolean {
  const src = sourceProjectText(row);
  const dst = beneficiaryProjectText(row);
  return src === dst || (Boolean(row.sourceProjectId) && row.sourceProjectId === row.beneficiaryProjectId && src === dst);
}
function projectPairSummary(row: FundMovementListItem): string {
  if (isSameProject(row)) return sourceProjectText(row);
  return `${sourceProjectText(row)} → ${beneficiaryProjectText(row)}`;
}
function sourceCompanyText(row: FundMovementListItem): string {
  return row.sourceCompanyName?.trim() || "未登记公司";
}
function beneficiaryCompanyText(row: FundMovementListItem): string {
  return row.beneficiaryCompanyName?.trim() || "未登记公司";
}
function isSameCompany(row: FundMovementListItem): boolean {
  return sourceCompanyText(row) === beneficiaryCompanyText(row);
}
function companyPairSummary(row: FundMovementListItem): string {
  if (isSameCompany(row)) return sourceCompanyText(row);
  return `${sourceCompanyText(row)} → ${beneficiaryCompanyText(row)}`;
}
function safeTargetPath(row: FundMovementListItem): string | null {
  const path = typeof row.targetPath === "string" ? row.targetPath.trim() : "";
  return path && isSafeInternalHref(path) ? path : null;
}
function handlerText(row: FundMovementListItem): string {
  return row.handlerName?.trim() || "—";
}
function reasonText(row: FundMovementListItem): string {
  return row.reasonSummary?.trim() || "—";
}
function sourceCodeText(row: FundMovementListItem): string {
  return row.sourceDocumentCode?.trim() || "—";
}

const filteredAndSortedRows = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  const matched = rows.value.filter((row) => {
    if (projectFilter.value) {
      if (row.sourceProjectId !== projectFilter.value && row.beneficiaryProjectId !== projectFilter.value) {
        return false;
      }
    }
    if (kindFilter.value && row.kind !== kindFilter.value) {
      return false;
    }
    if (statusFilter.value && row.status !== statusFilter.value) {
      return false;
    }
    if (!kw) return true;
    const haystack = [
      row.sourceDocumentCode ?? "",
      kindLabel(row.kind),
      row.sourceProjectName ?? "",
      row.beneficiaryProjectName ?? "",
      row.sourceCompanyName ?? "",
      row.beneficiaryCompanyName ?? "",
      row.reasonSummary ?? "",
      row.handlerName ?? "",
      statusLabels[row.status] ?? ""
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(kw);
  });

  const activeSort = tablePrefs.sort.value ?? DEFAULT_MOVEMENT_SORT;
  const factor = activeSort.direction === "asc" ? 1 : -1;
  return [...matched].sort((left, right) => {
    if (activeSort.key === "paymentAmountCents") {
      return compareBigIntCents(left.paymentAmountCents, right.paymentAmountCents) * factor;
    }
    return compareIsoTimestamp(left.createdAt, right.createdAt) * factor;
  });
});

const hasActiveFilters = computed(
  () =>
    Boolean(keyword.value.trim()) ||
    Boolean(kindFilter.value) ||
    Boolean(statusFilter.value) ||
    Boolean(projectFilter.value)
);

const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (kindFilter.value) {
    chips.push({ key: "kind", label: "资金用途", valueLabel: kindLabel(kindFilter.value) });
  }
  if (statusFilter.value) {
    chips.push({ key: "status", label: "状态", valueLabel: statusLabels[statusFilter.value] ?? "其他状态" });
  }
  if (projectFilter.value) {
    const matchedRow = rows.value.find(
      (row) => row.sourceProjectId === projectFilter.value || row.beneficiaryProjectId === projectFilter.value
    );
    const label = matchedRow
      ? (matchedRow.sourceProjectId === projectFilter.value ? matchedRow.sourceProjectName : matchedRow.beneficiaryProjectName) || "已选项目"
      : "已选项目";
    chips.push({ key: "project", label: "项目", valueLabel: label });
  }
  return chips;
});

function resetFilters() {
  keyword.value = "";
  kindFilter.value = "";
  statusFilter.value = "";
  projectFilter.value = "";
}

function removeFilterChip(key: string) {
  if (key === "kind") kindFilter.value = "";
  if (key === "status") statusFilter.value = "";
  if (key === "project") projectFilter.value = "";
}

const mobileRows = computed(() => filteredAndSortedRows.value.map((row) => ({
  id: row.id,
  title: `${kindLabel(row.kind)}${row.sourceDocumentCode ? ` · ${row.sourceDocumentCode}` : ""}`,
  meta: `${projectPairSummary(row)} · ${companyPairSummary(row)}`,
  status: statusLabels[row.status] ?? "待处理",
  tone: statusTone(row.status),
  amount: amount(row.paymentAmountCents),
  facts: [
    { label: "事由摘要", value: reasonText(row) },
    { label: "经办人", value: handlerText(row) },
    { label: "项目资金", value: amount(row.projectFundUsedCents) },
    { label: "公司垫资", value: amount(row.companyAdvanceCents) },
    { label: "提交时间", value: dateTime(row.createdAt) }
  ],
  nextAction: "查看详情"
})));

const withdrawDialogFacts = computed<ApprovalWithdrawFact[]>(() => {
  const target = withdrawTarget.value;
  if (!target) return [];
  return [
    { label: "资金用途", value: kindLabel(target.kind), emphasis: true },
    { label: "来源 / 受益项目", value: projectPairSummary(target) },
    { label: "移动金额", value: amount(target.paymentAmountCents), emphasis: true }
  ];
});

function openWithdrawDialog(row: FundMovementListItem) {
  if (!row.canWithdraw || actionLoading.value) return;
  withdrawTarget.value = row;
  withdrawError.value = "";
  withdrawDialogVisible.value = true;
}

async function withdrawFundMovementWithCapability(
  movementId: string,
  payload: Parameters<typeof withdrawFundMovement>[1]
) {
  const capability = await fetchFundMovements();
  const target = capability.find((item) => item.id === movementId);
  const operationAllowed = Boolean(target?.canWithdraw);
  if (!operationAllowed) throw new Error("当前资金移动状态或岗位无权撤回");
  return withdrawFundMovement(movementId, payload);
}

async function submitFundMovementWithCapability(
  movementId: string,
  payload: Parameters<typeof submitFundMovement>[1]
) {
  const capability = await fetchFundMovements();
  const target = capability.find((item) => item.id === movementId);
  const operationAllowed = Boolean(target?.canResubmit);
  if (!operationAllowed) throw new Error("当前资金移动状态或岗位不允许重新提交");
  return submitFundMovement(movementId, payload);
}

async function abandonFundMovementWithCapability(
  movementId: string,
  payload: Parameters<typeof abandonFundMovement>[1]
) {
  const capability = await fetchFundMovements();
  const target = capability.find((item) => item.id === movementId);
  const operationAllowed = Boolean(target?.canAbandon);
  if (!operationAllowed) throw new Error("当前资金移动状态或岗位不允许放弃草稿");
  return abandonFundMovement(movementId, payload);
}

async function handleWithdrawConfirm(reason: string) {
  const target = withdrawTarget.value;
  if (!target || actionLoading.value) return;
  actionLoading.value = true;
  withdrawError.value = "";
  try {
    await withdrawFundMovementWithCapability(target.id, {
      expectedRevision: target.revision,
      reason
    });
    withdrawDialogVisible.value = false;
    withdrawTarget.value = null;
    toastSuccess("已撤回资金移动至草稿，可重新提交或放弃");
    await load();
    if (selectedMovement.value?.id === target.id) {
      selectedMovement.value = rows.value.find((item) => item.id === target.id) ?? null;
    }
  } catch (error) {
    withdrawError.value = formatUnknownApiError(error, "撤回资金移动失败");
  } finally {
    actionLoading.value = false;
  }
}

async function handleResubmit(row: FundMovementListItem) {
  if (!row.canResubmit || actionLoading.value) return;
  actionLoading.value = true;
  errorMessage.value = "";
  try {
    await submitFundMovementWithCapability(row.id, { expectedRevision: row.revision });
    toastSuccess("资金移动已重新提交待确认");
    await load();
    if (selectedMovement.value?.id === row.id) {
      selectedMovement.value = rows.value.find((item) => item.id === row.id) ?? null;
    }
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "重新提交资金移动失败");
  } finally {
    actionLoading.value = false;
  }
}

async function handleAbandon(row: FundMovementListItem) {
  if (!row.canAbandon || actionLoading.value) return;
  actionLoading.value = true;
  errorMessage.value = "";
  try {
    await abandonFundMovementWithCapability(row.id, { expectedRevision: row.revision });
    toastSuccess("资金移动草稿已放弃");
    await load();
    if (selectedMovement.value?.id === row.id) {
      selectedMovement.value = rows.value.find((item) => item.id === row.id) ?? null;
    }
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "放弃资金移动草稿失败");
  } finally {
    actionLoading.value = false;
  }
}

function openMovement(id: string) {
  selectedMovement.value = rows.value.find((row) => row.id === id) ?? null;
}
function loadError(error: unknown) {
  errorMessage.value = formatUnknownApiError(error, "读取资金移动工作台失败");
}
async function load() {
  loading.value = true;
  errorMessage.value = "";
  try {
    rows.value = await fetchFundMovements();
  } catch (error) {
    loadError(error);
  } finally {
    loading.value = false;
  }
}
onMounted(() => void load());
</script>

<template>
  <section class="fund-movement-page jg-responsive-ledger">
    <JgPageHeader title="资金移动（历史只读归档）" />

    <t-alert
      theme="warning"
      title="本页面为历史资金移动只读归档台账"
    >
      <template #message>
        <div class="movement-archive-banner">
          <span>
            日常公司间资金调拨请改走「公司互转台账」，各项目资金池占用与结余核算请前往「集团资金池与项目内部银行总表」。本页仅保留历史记录供只读核查。
          </span>
          <div class="movement-archive-banner__links">
            <JgBusinessRecordLink
              to="/公司互转台账"
              appearance="button-outline"
              size="small"
              label="前往公司互转台账"
            />
            <JgBusinessRecordLink
              to="/资金账户/内部银行总表"
              appearance="button-outline"
              size="small"
              label="前往内部银行总表"
            />
          </div>
        </div>
      </template>
    </t-alert>

    <section class="jg-ledger-card movement-ledger">
      <div class="jg-ledger-card__tabs movement-ledger__head">
        <h2>资金移动历史记录</h2>
        <details class="movement-rules-toggle">
          <summary>办理说明</summary>
          <p>每条资金移动按项目分腿形成经营事实；确认前会重新核验分腿、往来、余额和职责分离，本页不直接执行付款。</p>
        </details>
      </div>

      <div class="movement-ledger__toolbar">
        <JgFilterBar
          v-model:keyword="keyword"
          filter-mode="client-all"
          embedded
          keyword-placeholder="搜索来源单号 / 项目 / 公司 / 事由 / 经办人"
          keyword-aria-label="搜索资金移动记录"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-reset="true"
          :loading="loading"
          @reset="resetFilters"
          @remove-chip="removeFilterChip"
        >
          <template #primary>
            <div class="movement-ledger__filter-field">
              <t-select
                v-model="kindFilter"
                :options="kindOptions"
                size="medium"
                aria-label="按资金用途筛选"
                :disabled="loading"
              />
            </div>
            <div class="movement-ledger__filter-field">
              <t-select
                v-model="statusFilter"
                :options="statusOptions"
                size="medium"
                aria-label="按状态筛选"
                :disabled="loading"
              />
            </div>
          </template>
        </JgFilterBar>
      </div>

      <JgResultState
        :loading="loading"
        :has-results="filteredAndSortedRows.length > 0"
        :error="errorMessage"
        empty-title="暂无资金移动"
        empty-description="资金移动由受控来源流程产生，本页不创建银行付款事实。"
        @retry="load"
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
            :data="filteredAndSortedRows"
            :loading="loading"
            @sort-change="handleSortChange"
            @reset-preferences="handleResetPreferences"
          >
            <template #toolbar-left>
              <span class="movement-ledger__count">
                {{ hasActiveFilters ? `匹配 ${filteredAndSortedRows.length} / ${rows.length} 条记录` : `共 ${rows.length} 条记录` }}
              </span>
            </template>
            <template #sourceDocumentCode="{ row }">
              <JgBusinessRecordLink
                v-if="safeTargetPath(row)"
                :to="safeTargetPath(row)!"
                :label="row.sourceDocumentCode?.trim() || '查看原单'"
                mono
                :new-tab="true"
              />
              <span
                v-else
                class="jg-mono-code"
              >{{ sourceCodeText(row) }}</span>
            </template>
            <template #kind="{ row }">
              {{ kindLabel(row.kind) }}
            </template>
            <template #projects="{ row }">
              <div class="movement-pair-cell">
                <template v-if="isSameProject(row)">
                  <span>{{ sourceProjectText(row) }}</span>
                </template>
                <template v-else>
                  <span><em class="movement-pair-cell__tag">来源</em> {{ sourceProjectText(row) }}</span>
                  <span><em class="movement-pair-cell__tag">受益</em> {{ beneficiaryProjectText(row) }}</span>
                </template>
              </div>
            </template>
            <template #companies="{ row }">
              <div class="movement-pair-cell">
                <template v-if="isSameCompany(row)">
                  <span>{{ sourceCompanyText(row) }}</span>
                </template>
                <template v-else>
                  <span><em class="movement-pair-cell__tag">出资</em> {{ sourceCompanyText(row) }}</span>
                  <span><em class="movement-pair-cell__tag">受益</em> {{ beneficiaryCompanyText(row) }}</span>
                </template>
              </div>
            </template>
            <template #reasonSummary="{ row }">
              <JgLedgerSummaryCell :text="reasonText(row)" />
            </template>
            <template #paymentAmountCents="{ row }">
              <div class="movement-amount-cell">
                <span class="movement-amount jg-money">{{ amount(row.paymentAmountCents) }}</span>
                <span class="movement-amount-cell__sub jg-money">
                  项目 {{ amount(row.projectFundUsedCents) }} · 垫资 {{ amount(row.companyAdvanceCents) }}
                </span>
              </div>
            </template>
            <template #handlerName="{ row }">
              <span>{{ handlerText(row) }}</span>
            </template>
            <template #legs="{ row }">
              {{ row.legs.length }} 条
            </template>
            <template #repayment="{ row }">
              <p
                v-for="debt in row.repaymentBalances ?? []"
                :key="debt.originalId"
                class="movement-repayment"
              >
                未清 {{ amount(debt.remainingCents) }} · 可申请 {{ amount(debt.availableCents) }}
                <JgBusinessRecordLink
                  class="movement-link"
                  :to="{ path: '/公司互转台账', query: { originalFundMovementRelationshipId: debt.originalId } }"
                  label="申请归还"
                  :new-tab="true"
                />
              </p>
              <span
                v-if="!(row.repaymentBalances && row.repaymentBalances.length)"
                class="movement-amount-cell__sub"
              >—</span>
            </template>
            <template #status="{ row }">
              <JgStatusTag
                :label="statusLabelOf(row)"
                :tone="statusTone(row.status, row.isAbandoned)"
              />
            </template>
            <template #createdAt="{ row }">
              <span class="jg-mono-code">{{ dateTime(row.createdAt) }}</span>
            </template>
            <template #actions="{ row }">
              <div class="movement-row-actions">
                <JgBusinessRecordLink
                  v-if="safeTargetPath(row)"
                  :to="safeTargetPath(row)!"
                  label="查看原单"
                  :new-tab="true"
                />
                <t-button
                  v-if="row.canWithdraw"
                  variant="text"
                  theme="warning"
                  size="small"
                  :disabled="actionLoading"
                  @click="openWithdrawDialog(row)"
                >
                  撤回
                </t-button>
                <t-button
                  v-if="row.canResubmit"
                  variant="text"
                  theme="primary"
                  size="small"
                  :disabled="actionLoading"
                  @click="handleResubmit(row)"
                >
                  重提
                </t-button>
                <t-popconfirm
                  v-if="row.canAbandon"
                  content="确认放弃该资金移动草稿吗？放弃后将不可重新提交。"
                  @confirm="handleAbandon(row)"
                >
                  <t-button
                    variant="text"
                    theme="danger"
                    size="small"
                    :disabled="actionLoading"
                  >
                    放弃
                  </t-button>
                </t-popconfirm>
                <t-button
                  variant="text"
                  theme="primary"
                  size="small"
                  @click="openMovement(row.id)"
                >
                  详情
                </t-button>
              </div>
            </template>
          </JgLedgerTable>
        </div>
        <div
          v-else
          class="movement-mobile-wrap"
        >
          <BusinessMobileCards
            :items="mobileRows"
            :loading="loading"
            @open="openMovement"
          />
        </div>
      </JgResultState>

      <footer
        v-if="filteredAndSortedRows.length"
        class="jg-ledger-card__footer"
      >
        <span>共 {{ filteredAndSortedRows.length }} 条资金移动记录</span>
      </footer>
    </section>
    <t-dialog
      v-if="selectedMovement"
      :visible="true"
      :header="kindLabel(selectedMovement.kind)"
      :footer="false"
      :close-on-esc-keydown="true"
      :close-on-overlay-click="true"
      destroy-on-close
      @close="selectedMovement = null"
    >
      <dl class="fund-movement-page__facts">
        <div v-if="selectedMovement.sourceDocumentCode || safeTargetPath(selectedMovement)">
          <dt>来源单据</dt>
          <dd>
            <JgBusinessRecordLink
              v-if="safeTargetPath(selectedMovement)"
              :to="safeTargetPath(selectedMovement)!"
              :label="selectedMovement.sourceDocumentCode?.trim() || '查看原单'"
              mono
              :new-tab="true"
            />
            <span
              v-else
              class="jg-mono-code"
            >{{ sourceCodeText(selectedMovement) }}</span>
          </dd>
        </div>
        <div><dt>状态</dt><dd>{{ statusLabelOf(selectedMovement) }}</dd></div>
        <div><dt>来源项目</dt><dd>{{ sourceProjectText(selectedMovement) }}</dd></div>
        <div><dt>受益项目</dt><dd>{{ beneficiaryProjectText(selectedMovement) }}</dd></div>
        <div><dt>来源公司</dt><dd>{{ sourceCompanyText(selectedMovement) }}</dd></div>
        <div><dt>受益公司</dt><dd>{{ beneficiaryCompanyText(selectedMovement) }}</dd></div>
        <div><dt>事由摘要</dt><dd>{{ reasonText(selectedMovement) }}</dd></div>
        <div><dt>经办人</dt><dd>{{ handlerText(selectedMovement) }}</dd></div>
        <div><dt>移动金额</dt><dd>{{ amount(selectedMovement.paymentAmountCents) }}</dd></div>
        <div><dt>项目资金</dt><dd>{{ amount(selectedMovement.projectFundUsedCents) }}</dd></div>
        <div><dt>公司垫资</dt><dd>{{ amount(selectedMovement.companyAdvanceCents) }}</dd></div>
        <div><dt>分腿笔数</dt><dd>{{ selectedMovement.legs.length }} 条</dd></div>
        <div><dt>提交时间</dt><dd class="jg-mono-code">{{ dateTime(selectedMovement.createdAt) }}</dd></div>
      </dl>
      <p
        v-for="debt in selectedMovement.repaymentBalances ?? []"
        :key="debt.originalId"
      >
        未清 {{ amount(debt.remainingCents) }} · 可申请 {{ amount(debt.availableCents) }}
        <JgBusinessRecordLink
          :new-tab="true"
          :to="{ path: '/公司互转台账', query: { originalFundMovementRelationshipId: debt.originalId } }"
          label="申请归还"
        />
      </p>
      <div
        v-if="selectedMovement.canWithdraw || selectedMovement.canResubmit || selectedMovement.canAbandon"
        class="movement-dialog-actions"
      >
        <t-button
          v-if="selectedMovement.canWithdraw"
          theme="warning"
          variant="outline"
          :disabled="actionLoading"
          @click="openWithdrawDialog(selectedMovement)"
        >
          撤回至草稿
        </t-button>
        <t-button
          v-if="selectedMovement.canResubmit"
          theme="primary"
          :loading="actionLoading"
          @click="handleResubmit(selectedMovement)"
        >
          重新提交确认
        </t-button>
        <t-popconfirm
          v-if="selectedMovement.canAbandon"
          content="确认放弃该资金移动草稿吗？放弃后将不可重新提交。"
          @confirm="handleAbandon(selectedMovement)"
        >
          <t-button
            theme="danger"
            variant="outline"
            :disabled="actionLoading"
          >
            放弃草稿
          </t-button>
        </t-popconfirm>
      </div>
    </t-dialog>

    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialogVisible"
      title="撤回资金移动提交"
      :facts="withdrawDialogFacts"
      extra-hint="撤回后该笔资金移动将回到草稿状态，可重新提交确认或放弃。"
      :loading="actionLoading"
      :error="withdrawError"
      confirm-text="确认撤回"
      cancel-text="继续等待确认"
      @confirm="handleWithdrawConfirm"
    />
  </section>
</template>

<style scoped>
.fund-movement-page { display: grid; gap: var(--jg-space-md); min-width: 0; }
.movement-archive-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.movement-archive-banner__links {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.movement-ledger__head { justify-content: space-between; flex-wrap: wrap; min-height: 44px; gap: var(--jg-space-sm); }
.movement-ledger__head h2 { margin: 0; font-size: var(--jg-font-size-section-title); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.movement-ledger__toolbar { padding: var(--jg-space-sm) var(--jg-space-lg); border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle); }
.movement-ledger__filter-field { flex: 0 1 200px; min-width: 150px; max-width: 240px; }
.movement-ledger__count { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.movement-rules-toggle { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); }
.movement-rules-toggle summary { cursor: pointer; user-select: none; }
.movement-rules-toggle p { margin: var(--jg-space-xs) 0 var(--jg-space-sm); padding: var(--jg-space-xs) var(--jg-space-sm); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-control); background: var(--jg-color-bg-muted); }
.movement-ledger :deep(.t-table th) { background: var(--jg-color-bg-muted); color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-semibold); }
.movement-ledger :deep(.t-table td) { font-size: var(--jg-font-size-body); }
.movement-pair-cell { display: grid; gap: var(--jg-space-xs); }
.movement-pair-cell__tag { font-style: normal; color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); margin-right: var(--jg-space-xs); }
.movement-amount-cell { display: grid; justify-items: end; gap: var(--jg-space-xs); }
.movement-amount-cell__sub { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.movement-amount { font-weight: var(--jg-font-weight-semibold); font-variant-numeric: tabular-nums; color: var(--jg-color-text-primary); }
.movement-repayment { margin: 0; font-size: var(--jg-font-size-meta); }
.movement-link { color: var(--jg-color-brand); }
.movement-row-actions { display: inline-flex; align-items: center; gap: var(--jg-space-xs); white-space: nowrap; }
.movement-dialog-actions { display: flex; flex-wrap: wrap; gap: var(--jg-space-sm); margin-top: var(--jg-space-md); }
.movement-mobile-wrap { display: none; }
.fund-movement-page__facts { display: grid; gap: var(--jg-space-sm); margin: 0; }
.fund-movement-page__facts div { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: var(--jg-space-sm); }
.fund-movement-page__facts dt { color: var(--jg-color-text-tertiary); }
.fund-movement-page__facts dd { margin: 0; overflow-wrap: anywhere; }
@media (max-width: 767px) { .movement-mobile-wrap { display: block; padding: var(--jg-space-sm); } }
</style>
