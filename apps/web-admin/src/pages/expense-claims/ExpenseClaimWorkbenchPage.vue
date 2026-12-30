<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { hasNavigationEntryAccess } from "@jiangkong/shared-domain";
import type { TableSort } from "tdesign-vue-next";
import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import {
  appendUpcomingTurnMobileText,
  hasUpcomingApprovalTurn
} from "../../components/jg-pending-handler.helpers";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import LedgerExportDialog from "../../components/LedgerExportDialog.vue";
import {
  downloadExpenseClaimLedger,
  fetchExpenseClaimLedger,
  type ExpenseClaimLedgerQuery,
  type ExpenseClaimLedgerRow,
  type ExpenseClaimWorkbenchView
} from "../../api/expense-claim.api";
import {
  fetchOfflinePaidBackfills,
  type OfflineBackfillListItem
} from "../../api/offline-paid-backfill.api";
import { fetchProjects, type ProjectOptionReadModel } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgResultState from "../../components/JgResultState.vue";
import type { JgResultStateAction } from "../../components/jg-result-state.config";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { centsTextToYuanText, formatCentsDisplay, formatYuanDisplay } from "../../lib/money";
import { formatBeijingDateTime } from "../../lib/date-display";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  sanitizeLedgerDisplayText
} from "../../lib/ledger-plain-text";
import {
  formatTenThousandthsBigIntYuan,
  sumDisplayAmountsScaled
} from "../../lib/ledger-totals";
import { useUrlQuerySync } from "../../lib/url-query-sync";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

type ExpenseClaimWorkbenchTab = ExpenseClaimWorkbenchView | "offline_backfill";

interface ExpenseLedgerPosition {
  userId: string;
  claimId: string;
  tab?: ExpenseClaimWorkbenchTab;
  query: ExpenseClaimLedgerQuery;
  sort: PersonalTableSort | null;
  filtersExpanded: boolean;
  scrollTop?: number;
}

interface UnifiedExpenseWorkbenchRow extends ExpenseClaimLedgerRow {
  refundedAmountCents?: string;
  isOfflineBackfill?: boolean;
  offlineBackfillId?: string;
  offlineRemainingLoanCents?: string;
  isExternalApplicant?: boolean;
}

const OFFLINE_BACKFILL_CREATE_ROLES = new Set(["comprehensive_director", "finance_staff", "finance_director"]);
const OFFLINE_BACKFILL_READ_ROLES = new Set([
  "comprehensive_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager"
]);

const userRoleSet = computed(() => new Set([
  ...(auth.user?.globalRoleKeys ?? []),
  ...(auth.user?.roleKeys ?? [])
]));
const userGlobalRoleSet = computed(() => new Set(auth.user?.globalRoleKeys ?? []));
const canCreateOfflineBackfill = computed(() =>
  [...userGlobalRoleSet.value].some(role => OFFLINE_BACKFILL_CREATE_ROLES.has(role))
);
const canViewOfflineBackfills = computed(() =>
  [...userGlobalRoleSet.value].some(role => OFFLINE_BACKFILL_READ_ROLES.has(role))
);
const canOpenFundsBatchPayment = computed(() =>
  hasNavigationEntryAccess(
    "fund_handling_workbench",
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  ) &&
  [...userRoleSet.value].some(
    role => role === "finance_staff" || role === "finance_director" || role === "comprehensive_director"
  )
);
const canCreateExpenseClaim = computed(() => {
  const roles = userRoleSet.value;
  if (!roles.size) return true;
  const nonAdmin = [...roles].filter((role) => role !== "super_admin");
  if (!nonAdmin.length) return false;
  if (nonAdmin.length === 1 && nonAdmin[0] === "finance_accountant") return false;
  return true;
});
const hasActiveFilters = computed(() =>
  Boolean(keyword.value.trim() || projectId.value || status.value || claimType.value || dateFrom.value || dateTo.value)
);
const emptyClaimActions = computed<JgResultStateAction[]>(() => {
  if (isOfflineBackfillTab.value) {
    if (hasActiveFilters.value || !canCreateOfflineBackfill.value) return [];
    return [{ label: "补录线下已付单据", to: "/线下已付补录/新建", primary: true }];
  }
  if (hasActiveFilters.value || !canCreateExpenseClaim.value) return [];
  const loc = createClaimLocation.value;
  const to =
    typeof loc === "string"
      ? loc
      : `${loc.path}?type=${encodeURIComponent(loc.query.type)}`;
  return [{ label: "新建报销单", to, primary: true }];
});
const emptyClaimDescription = computed(() => {
  if (isOfflineBackfillTab.value) {
    if (hasActiveFilters.value) {
      return "当前筛选条件下未找到匹配的线下已付补录单据，可调整或重置筛选条件。";
    }
    return canCreateOfflineBackfill.value
      ? "本页签独立展示线下已付补录单据，不与线上费用申请混排；如需登记，请点击「补录线下已付单据」。"
      : "当前账号可见范围内暂无线下已付补录单据。";
  }
  if (hasActiveFilters.value) {
    return "当前筛选条件下未找到匹配记录，可调整或重置筛选条件。";
  }
  if (!canCreateExpenseClaim.value) {
    return "当前账号仅可查阅可见范围内的费用与报销记录。";
  }
  return "可直接新建报销单、暂支备用金或无合同直接付款，提交后统一在此追踪进度。";
});

const SERVER_WORKBENCH_VIEW_SET = new Set<ExpenseClaimWorkbenchView>([
  "all",
  "drafts",
  "in_progress",
  "pending_funds",
  "completed",
  "ended"
]);

function normalizeWorkbenchTab(value: unknown): ExpenseClaimWorkbenchTab {
  if (value === "offline_backfill") {
    return canViewOfflineBackfills.value ? "offline_backfill" : "all";
  }
  return typeof value === "string" && SERVER_WORKBENCH_VIEW_SET.has(value as ExpenseClaimWorkbenchView)
    ? (value as ExpenseClaimWorkbenchView)
    : "all";
}

const historyPosition = window.history.state?.expenseLedgerPosition as ExpenseLedgerPosition | undefined;
const returnPosition = historyPosition?.userId === auth.user?.id ? historyPosition : undefined;
const returnQuery = returnPosition?.query;
const view = ref<ExpenseClaimWorkbenchTab>(
  normalizeWorkbenchTab(route.query.view ?? returnPosition?.tab ?? returnQuery?.view)
);
const isOfflineBackfillTab = computed(() => view.value === "offline_backfill");
const results = ref<HTMLElement | null>(null);
const mobileResults = ref<HTMLElement | null>(null);
const isCompact = useCompactViewport();
const searchField = ref<HTMLElement | null>(null);
let pendingReturnFocus = returnPosition?.claimId;
let pendingReturnScrollTop =
  typeof returnPosition?.scrollTop === "number" && Number.isFinite(returnPosition.scrollTop)
    ? returnPosition.scrollTop
    : undefined;
const loading = ref(false);
const loadError = ref("");
const offlineLoadError = ref("");
const rows = ref<ExpenseClaimLedgerRow[]>([]);
const offlineBackfillItems = ref<OfflineBackfillListItem[]>([]);
const projects = ref<ProjectOptionReadModel[]>([]);
const total = ref(0);
const currentPage = ref(returnQuery?.page ?? 1);
const pageSize = 20;
const summary = ref({ total: 0, drafts: 0, inProgress: 0, pendingFunds: 0, completed: 0, ended: 0, knownAmountRows: 0 });
const activeLoadError = computed(() =>
  isOfflineBackfillTab.value ? offlineLoadError.value : loadError.value
);

function isOfflineEnded(item: OfflineBackfillListItem): boolean {
  return item.status === "reversed" || item.status === "cancelled";
}

function isOwnOfflineDraftOrReturned(item: OfflineBackfillListItem): boolean {
  const currentUserId = auth.user?.id?.trim();
  if (!currentUserId) return false;
  return (
    (item.status === "draft" || item.status === "returned") &&
    item.createdByUserId === currentUserId
  );
}

function isOfflineVisibleToCurrentUser(item: OfflineBackfillListItem): boolean {
  if (item.status === "draft" || item.status === "returned") {
    return isOwnOfflineDraftOrReturned(item);
  }
  return true;
}

function matchesOfflineBackfillStatusFilter(
  item: OfflineBackfillListItem,
  filterStatus: string
): boolean {
  const trimmed = filterStatus.trim();
  if (!trimmed) return true;
  if (item.statusLabel === trimmed || item.status === trimmed) return true;
  if (trimmed === "审批中") return item.status === "pending_review";
  if (trimmed === "已驳回") return item.status === "returned";
  if (trimmed === "已放弃") return isOfflineEnded(item);
  if (trimmed === "草稿") return item.status === "draft";
  if (trimmed === "已生效" || trimmed === "已复核确认") return item.status === "confirmed";
  if (trimmed === "公司补付完成") {
    return item.status === "confirmed" && item.businessType !== "employee_loan";
  }
  if (trimmed === "已放款") {
    return item.status === "confirmed" && item.businessType === "employee_loan";
  }
  if (trimmed === "借款冲销完成") {
    return (
      item.status === "confirmed" &&
      item.businessType === "employee_loan" &&
      (item.loanOffsetStatus === "full" ||
        (parseSortableCents(item.remainingLoanAmountCents) === 0n &&
          parseSortableCents(item.loanOffsetAmountCents) > 0n))
    );
  }
  return false;
}

const scopedOfflineBackfillItems = computed<OfflineBackfillListItem[]>(() => {
  const applied = appliedOfflineFilters.value;
  return offlineBackfillItems.value.filter((item) => {
    if (!isOfflineVisibleToCurrentUser(item)) return false;
    if (applied.projectId && item.projectId !== applied.projectId) return false;
    if (applied.claimType === "reimbursement" && item.businessType !== "expense_reimbursement") return false;
    if (applied.claimType === "incidental_expense" && item.businessType !== "incidental_expense" && item.businessType !== "spot_procurement_payment") return false;
    if (applied.claimType === "loan" && item.businessType !== "employee_loan") return false;
    if (applied.dateFrom && item.paidOn < applied.dateFrom) return false;
    if (applied.dateTo && item.paidOn > applied.dateTo) return false;
    if (applied.status && !matchesOfflineBackfillStatusFilter(item, applied.status)) return false;
    return true;
  });
});

const filteredOfflineRows = computed<UnifiedExpenseWorkbenchRow[]>(() => {
  return scopedOfflineBackfillItems.value
    .map((item): UnifiedExpenseWorkbenchRow => {
      const mappedClaimType = item.businessType === "employee_loan"
        ? "loan"
        : item.businessType === "expense_reimbursement"
          ? "reimbursement"
          : "incidental_expense";
      const mappedStatus = item.status === "confirmed"
        ? "disbursed"
        : item.status === "pending_review"
          ? "approval_pending"
          : item.status === "returned"
            ? "rejected"
            : item.status === "draft"
              ? "draft"
              : "voided";
      const settledCents = item.status === "confirmed" ? item.paidAmountCents : "0";
      const safeRemainingLoanCents =
        item.status === "confirmed" && item.businessType === "employee_loan"
          ? item.remainingLoanAmountCents
          : "0";
      return {
        id: `offline:${item.id}`,
        offlineBackfillId: item.id,
        isOfflineBackfill: true,
        offlineRemainingLoanCents: safeRemainingLoanCents,
        code: item.code,
        claimType: mappedClaimType,
        claimTypeLabel: item.businessTypeLabel,
        categoryLabel: item.expenseCategory || "线下补录",
        loanFundingChannel: item.accountKind === "public_cash" ? "public_cash" : "company",
        status: mappedStatus,
        statusLabel: item.statusLabel,
        projectId: item.projectId,
        projectName: item.projectName,
        companyName: item.accountName,
        applicantName:
          item.businessType === "employee_loan" || item.businessType === "expense_reimbursement"
            ? item.payeeName?.trim() || item.createdByName
            : item.createdByName,
        isExternalApplicant: item.businessType === "employee_loan" && item.loanBorrowerUserId === null,
        handledByName: item.createdByName,
        reason: item.summary ? `${item.summary}（${item.reason}）` : item.reason,
        payeeName: item.payeeName,
        requestedAmountCents: item.paidAmountCents,
        requestedAmountYuan: item.paidAmountYuan,
        loanOffsetAmountCents: item.loanOffsetAmountCents,
        companyPayableAmountCents: item.paidAmountCents,
        fundedAmountCents: settledCents,
        createdAt: (item as { createdAt?: string }).createdAt ?? item.updatedAt,
        updatedAt: item.updatedAt,
        currentNodeName: item.status === "pending_review" ? "财务主管复核" : "—",
        pendingApproverNames: item.status === "pending_review" ? "财务主管" : "—",
        currentHandlerNames: item.currentHandlerNames,
        currentHandlerMode: item.currentHandlerMode,
        currentHandlerSubtitle: item.currentHandlerSubtitle,
        myApprovalTurnState: item.myApprovalTurnState,
        nodesAheadCount: item.nodesAheadCount,
        myUpcomingNodeName: item.myUpcomingNodeName,
        returnReason: item.status === "returned" ? "财务主管已退回，请查看详情并修改重提" : ""
      };
    })
    .sort((a, b) => compareUnifiedExpenseRows(a, b, tableSort.value));
});
function parseSortableTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function parseSortableCents(value: string | null | undefined): bigint {
  if (!value) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

function resolveSortableCreatedAt(row: UnifiedExpenseWorkbenchRow): string | null | undefined {
  return row.createdAt || row.submittedAt || row.updatedAt;
}

function compareUnifiedExpenseRows(
  a: UnifiedExpenseWorkbenchRow,
  b: UnifiedExpenseWorkbenchRow,
  sort: PersonalTableSort | null
): number {
  const direction = sort?.direction === "asc" ? 1 : -1;
  const key = sort?.key ?? "createdAt";
  if (key === "requestedAmount" || key === "requestedAmountCents") {
    const left = parseSortableCents(a.requestedAmountCents);
    const right = parseSortableCents(b.requestedAmountCents);
    if (left !== right) return left < right ? -direction : direction;
  } else if (key === "createdAt") {
    const diff =
      parseSortableTimestamp(resolveSortableCreatedAt(a)) -
      parseSortableTimestamp(resolveSortableCreatedAt(b));
    if (diff !== 0) return diff * direction;
  } else if (key === "updatedAt") {
    const diff = parseSortableTimestamp(a.updatedAt) - parseSortableTimestamp(b.updatedAt);
    if (diff !== 0) return diff * direction;
  } else {
    const left = String((a as unknown as Record<string, unknown>)[key] ?? "");
    const right = String((b as unknown as Record<string, unknown>)[key] ?? "");
    const cmp = left.localeCompare(right, "zh-CN");
    if (cmp !== 0) return cmp * direction;
  }
  const fallbackTimeDiff =
    parseSortableTimestamp(resolveSortableCreatedAt(b)) -
    parseSortableTimestamp(resolveSortableCreatedAt(a));
  if (fallbackTimeDiff !== 0) return fallbackTimeDiff;
  return b.code.localeCompare(a.code);
}

const displayRows = computed<UnifiedExpenseWorkbenchRow[]>(() => {
  if (isOfflineBackfillTab.value) {
    const start = (currentPage.value - 1) * pageSize;
    return filteredOfflineRows.value.slice(start, start + pageSize);
  }
  return rows.value;
});
const displayTotal = computed(() =>
  isOfflineBackfillTab.value ? filteredOfflineRows.value.length : total.value
);
const totalPages = computed(() => Math.max(1, Math.ceil(displayTotal.value / pageSize)));
const viewCountByKey = computed<Record<ExpenseClaimWorkbenchTab, number>>(() => ({
  all: summary.value.total,
  drafts: summary.value.drafts,
  in_progress: summary.value.inProgress,
  pending_funds: summary.value.pendingFunds,
  completed: summary.value.completed ?? 0,
  ended: summary.value.ended ?? 0,
  offline_backfill: filteredOfflineRows.value.length
}));
function serializeSortQuery(sort: PersonalTableSort | null | undefined): string {
  if (!sort?.key) return "";
  const apiKey = sort.key === "requestedAmount" ? "requestedAmountCents" : sort.key;
  return `${apiKey}:${sort.direction === "asc" ? "asc" : "desc"}`;
}
function parseSortQuery(raw: string | undefined): PersonalTableSort | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const [rawKey, rawDir] = trimmed.split(":");
  if (!rawKey) return null;
  const key = rawKey === "requestedAmountCents" ? "requestedAmount" : rawKey;
  const direction = rawDir === "asc" ? "asc" : "desc";
  return { key, direction };
}
const projectId = ref(returnQuery?.projectId ?? "");
const dateFrom = ref(returnQuery?.dateFrom ?? "");
const dateTo = ref(returnQuery?.dateTo ?? "");
const keyword = ref(returnQuery?.keyword ?? "");
const status = ref(returnQuery?.status ?? "");
const sortQuery = ref(
  typeof route.query.sort === "string"
    ? route.query.sort
    : (returnQuery?.sort ?? "")
);
function normalizeClaimTypeParam(value: unknown): "" | "reimbursement" | "incidental_expense" | "loan" {
  return value === "reimbursement" || value === "incidental_expense" || value === "loan" ? value : "";
}
const claimType = ref<"" | "reimbursement" | "incidental_expense" | "loan">(
  normalizeClaimTypeParam(route.query.type) || (returnQuery?.claimType ?? "")
);
const appliedOfflineFilters = ref<{
  projectId: string;
  keyword: string;
  claimType: "" | "reimbursement" | "incidental_expense" | "loan";
  dateFrom: string;
  dateTo: string;
  status: string;
}>({
  projectId: projectId.value,
  keyword: keyword.value.trim(),
  claimType: claimType.value,
  dateFrom: dateFrom.value,
  dateTo: dateTo.value,
  status: status.value
});
let syncingExternalExpenseQuery = false;
useUrlQuerySync({
  route,
  router,
  fields: {
    view: {
      type: "enum",
      state: view,
      allowed: ["all", "drafts", "in_progress", "pending_funds", "completed", "ended", "offline_backfill"],
      defaultValue: "all",
      parse: normalizeWorkbenchTab,
      debounceMs: 0
    },
    type: {
      type: "enum",
      state: claimType,
      allowed: ["", "reimbursement", "incidental_expense", "loan"],
      defaultValue: "",
      debounceMs: 0
    },
    projectId: { type: "string", state: projectId, debounceMs: 0 },
    dateFrom: { type: "string", state: dateFrom, debounceMs: 0 },
    dateTo: { type: "string", state: dateTo, debounceMs: 0 },
    status: { type: "string", state: status, debounceMs: 0 },
    sort: { type: "string", state: sortQuery, debounceMs: 0 },
    q: { type: "string", state: keyword },
    page: { type: "page", state: currentPage }
  },
  onExternalSync: () => {
    syncingExternalExpenseQuery = true;
    const nextSort = parseSortQuery(sortQuery.value) ?? { ...DEFAULT_EXPENSE_SORT };
    tablePrefs.setSort(nextSort);
    lastEffectiveSort = tableSort.value ? { ...tableSort.value } : { ...DEFAULT_EXPENSE_SORT };
    void loadWorkbench(currentPage.value);
    queueMicrotask(() => {
      syncingExternalExpenseQuery = false;
    });
  }
});
const expensePageFootData = computed(() => {
  if (!displayRows.value.length) return [];
  const requested = sumDisplayAmountsScaled(
    displayRows.value.map((row) =>
      row.requestedAmountYuan != null && row.requestedAmountYuan.trim() !== ""
        ? row.requestedAmountYuan
        : formatCentsDisplay(row.requestedAmountCents)
    )
  );
  const settled = sumDisplayAmountsScaled(displayRows.value.map((row) => settledAmount(row)));
  const outstanding = sumDisplayAmountsScaled(displayRows.value.map((row) => outstandingAmount(row)));
  const firstColKey = String(visibleTableColumns.value[0]?.colKey ?? "code");
  return [
    {
      [firstColKey]: `本页合计（${displayRows.value.length} 笔）`,
      requestedAmount:
        requested.count > 0 ? formatTenThousandthsBigIntYuan(requested.totalTenThousandths) : "—",
      settledAmount:
        settled.count > 0 ? formatTenThousandthsBigIntYuan(settled.totalTenThousandths) : "—",
      outstandingAmount:
        outstanding.count > 0 ? formatTenThousandthsBigIntYuan(outstanding.totalTenThousandths) : "—"
    }
  ];
});
const claimTypeOptions = [
  { label: "全部类型", value: "" },
  { label: "员工报销", value: "reimbursement" },
  { label: "无合同直接付款", value: "incidental_expense" },
  { label: "暂支备用金", value: "loan" }
];
const filtersExpanded = ref(returnPosition?.filtersExpanded ?? false);
const showExport = ref(false);
const exporting = ref(false);
const exportError = ref("");
let latestRequest = 0;

const viewOptions = computed<ReadonlyArray<{ label: string; value: ExpenseClaimWorkbenchTab }>>(() => {
  const base: Array<{ label: string; value: ExpenseClaimWorkbenchTab }> = [
    { label: "当前", value: "all" },
    { label: "我的草稿", value: "drafts" },
    { label: "审批中", value: "in_progress" },
    { label: "待付款 / 待冲销", value: "pending_funds" },
    { label: "已完成", value: "completed" },
    { label: "已放弃", value: "ended" }
  ];
  if (canViewOfflineBackfills.value) {
    base.push({ label: "线下已付补录", value: "offline_backfill" });
  }
  return base;
});

const statusOptions = [
  { label: "全部状态", value: "" },
  { label: "草稿", value: "草稿" },
  { label: "审批中", value: "审批中" },
  { label: "待公司付款", value: "待公司付款" },
  { label: "部分公司付款", value: "部分公司付款" },
  { label: "公司补付完成", value: "公司补付完成" },
  { label: "待放款", value: "待放款" },
  { label: "部分放款", value: "部分放款" },
  { label: "已放款", value: "已放款" },
  { label: "借款冲销完成", value: "借款冲销完成" },
  { label: "审批通过，无需付款", value: "审批通过，无需付款" },
  { label: "已生效", value: "已生效" },
  { label: "已驳回", value: "已驳回" },
  { label: "已放弃", value: "已放弃" }
];

const DEFAULT_EXPENSE_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const EXPENSE_COLUMNS: JgLedgerColumnDefinition<UnifiedExpenseWorkbenchRow>[] = [
  { key: "code", label: "报销编号", required: true, fixed: "left", defaultWidth: 196, minWidth: 168, cellRole: "code" },
  { key: "statusLabel", label: "状态", defaultVisible: true, defaultWidth: 152, minWidth: 120, cellRole: "full-name" },
  { key: "pendingApproverNames", label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, defaultVisible: true, defaultWidth: 168, minWidth: 124, cellRole: "full-name" },
  { key: "claimTypeLabel", label: "业务类型", defaultVisible: true, defaultWidth: 128, minWidth: 108, cellRole: "short" },
  { key: "reason", label: "事由摘要", defaultVisible: true, defaultWidth: 260, minWidth: 180, cellRole: "summary" },
  { key: "projectName", label: "项目或使用单位", required: true, defaultWidth: 210, minWidth: 160, cellRole: "full-name" },
  { key: "payeeName", label: "收款对象", defaultVisible: true, defaultWidth: 150, minWidth: 112, cellRole: "full-name" },
  { key: "handledByName", label: "经办人", defaultVisible: true, defaultWidth: 156, minWidth: 112, cellRole: "full-name" },
  { key: "requestedAmount", label: "申请金额", defaultVisible: true, defaultWidth: 148, minWidth: 124, cellRole: "money", sortable: true },
  { key: "createdAt", label: "提交时间", defaultVisible: true, defaultWidth: 164, minWidth: 148, cellRole: "time", sortable: true },
  { key: "companyName", label: "报销单位 / 付款主体", defaultVisible: false, defaultWidth: 200, minWidth: 150, cellRole: "full-name" },
  { key: "applicantName", label: "报销人 / 借款人", defaultVisible: false, defaultWidth: 156, minWidth: 120, cellRole: "full-name" },
  { key: "categoryLabel", label: "费用类别", defaultVisible: false, defaultWidth: 132, minWidth: 104, cellRole: "short" },
  { key: "settledAmount", label: "已付款/冲销", defaultVisible: false, defaultWidth: 148, minWidth: 124, cellRole: "money" },
  { key: "outstandingAmount", label: "待付金额", defaultVisible: false, defaultWidth: 148, minWidth: 124, cellRole: "money" },
  { key: "currentNodeName", label: "当前环节", defaultVisible: false, defaultWidth: 156, minWidth: 120, cellRole: "full-name" },
  { key: "returnReason", label: "退回原因", defaultVisible: false, defaultWidth: 220, minWidth: 160, cellRole: "summary" },
  { key: "updatedAt", label: "更新时间", defaultVisible: false, defaultWidth: 164, minWidth: 148, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 96, minWidth: 88, cellRole: "actions", resizable: false }
];

const tablePrefs = useTablePreferences<UnifiedExpenseWorkbenchRow>({
  pageId: "expense-claim-ledger",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: EXPENSE_COLUMNS,
  defaultSort: DEFAULT_EXPENSE_SORT
});

const parsedInitialUrlSort = parseSortQuery(sortQuery.value);
if (parsedInitialUrlSort) {
  tablePrefs.setSort(parsedInitialUrlSort);
} else if (returnPosition?.sort) {
  tablePrefs.setSort(returnPosition.sort);
}
if (!returnPosition && tablePrefs.query.value && !keyword.value) {
  keyword.value = tablePrefs.query.value;
}

const tableSort = tablePrefs.sort;
const visibleTableColumns = tablePrefs.resolvedColumns;
let lastEffectiveSort: PersonalTableSort = tableSort.value
  ? { ...tableSort.value }
  : { ...DEFAULT_EXPENSE_SORT };

function parseSortContext(
  context?: TableSort | { sortBy?: string; descending?: boolean } | null
): PersonalTableSort | null {
  if (!context) return null;
  const candidate = Array.isArray(context) ? context[0] : context;
  if (!candidate || typeof candidate !== "object" || !("sortBy" in candidate)) return null;
  if (typeof candidate.sortBy !== "string" || !candidate.sortBy) return null;
  return {
    key: candidate.sortBy,
    direction: candidate.descending ? "desc" : "asc"
  };
}

function resolveNextExpenseSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? DEFAULT_EXPENSE_SORT;
  if (prev.key === DEFAULT_EXPENSE_SORT.key && prev.direction === "desc") {
    return { key: DEFAULT_EXPENSE_SORT.key, direction: "asc" };
  }
  return { ...DEFAULT_EXPENSE_SORT };
}

const exportColumnOptions = computed(() =>
  tablePrefs.columnSettingsOptions.value
    .filter((column) => column.key !== "operation")
    .map((column) => ({
      key: column.key,
      label: column.label,
      required: Boolean(column.required)
    }))
);

const exportVisibleColumnKeys = computed(() =>
  tablePrefs.visibleColumnKeys.value.filter((key) => key !== "operation")
);

const exportFilters = computed(() => {
  const filters: Array<{ label: string; value: string }> = [];
  const project = projects.value.find((item) => item.id === projectId.value);
  if (project) filters.push({ label: "项目", value: project.name });
  if (dateFrom.value) filters.push({ label: "开始日期", value: dateFrom.value });
  if (dateTo.value) filters.push({ label: "结束日期", value: dateTo.value });
  if (status.value) filters.push({ label: "状态", value: status.value });
  if (claimType.value) {
    filters.push({
      label: "业务类型",
      value: claimTypeOptions.find((item) => item.value === claimType.value)?.label ?? sanitizeLedgerDisplayText(claimType.value, "已选类型")
    });
  }
  if (keyword.value.trim()) filters.push({ label: "关键词", value: keyword.value.trim() });
  if (view.value !== "all") {
    filters.push({
      label: "办理视图",
      value: viewOptions.value.find((item) => item.value === view.value)?.label ?? sanitizeLedgerDisplayText(view.value, "已选视图")
    });
  }
  if (filteredOfflineRows.value.length > 0) {
    filters.push({
      label: "导出范围说明",
      value: "本导出仅含线上费用申请；线下补录单请到「资金账户 → 流水与核对记录 → 导出 Excel（.xlsx）」统一导出"
    });
  }
  return filters;
});

const mobileRows = computed(() => displayRows.value.map((row) => ({
  id: row.id,
  title: `${row.isOfflineBackfill ? "[线下补录] " : ""}${row.reason || row.claimTypeLabel}`,
  code: row.code,
  meta: row.projectName,
  status: row.statusLabel,
  tone: statusTone(row.status, Boolean(row.latestRejection)),
  amount: `${row.isOfflineBackfill ? "实付" : "申请"} ${formatLedgerMoney(row.requestedAmountYuan, row.requestedAmountCents)}`,
  facts: [
    ...(row.latestRejection
      ? [{ label: "驳回意见", value: `${row.latestRejection.actorName}：${row.latestRejection.comment || "已驳回，请核对修改"}` }]
      : []),
    ...(row.currentHandlerNames?.length || hasUpcomingApprovalTurn(row)
      ? [{
          label: LEDGER_PENDING_HANDLER_COLUMN_TITLE,
          value: appendUpcomingTurnMobileText(
            (row.currentHandlerNames ?? []).join(row.currentHandlerMode === "any" ? " / " : "、"),
            row
          )
        }]
      : row.pendingApproverNames && row.pendingApproverNames !== "—"
        ? [{ label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, value: sanitizeLedgerDisplayText(row.pendingApproverNames, "—") }]
        : row.currentNodeName && row.currentNodeName !== "—"
          ? [{ label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, value: sanitizeLedgerDisplayText(row.currentNodeName, "—") }]
          : []),
    { label: row.isOfflineBackfill ? "付款账户" : "报销单位", value: row.companyName },
    {
      label: "报销人 / 借款人",
      value: row.applicantUserId === null || row.isExternalApplicant
        ? `${row.applicantName}（非系统内人员）`
        : row.applicantName
    },
    { label: "收款对象", value: row.payeeName }
  ],
  nextAction: row.isOfflineBackfill
    ? "查看线下补录详情"
    : row.status === "voided" || row.status === "withdrawn"
      ? "查看已放弃留痕"
      : row.status === "paid" || row.status === "offset_completed" || row.status === "disbursed"
        ? "查看已完成记录"
        : row.latestRejection
          ? "查看驳回意见并修改重提"
          : row.status === "draft"
            ? "继续填写"
            : "查看办理进度",
  to: rowDetailLocation(row)
})));

function claimTypeLabel(value: string) {
  return value === "loan" ? "暂支备用金" : value === "incidental_expense" ? "无合同直接付款" : "员工报销";
}

function statusTone(value: string, hasRejection = false) {
  if (["paid", "offset_completed", "disbursed"].includes(value)) return "success" as const;
  if (value === "rejected" || (value === "draft" && hasRejection)) return "danger" as const;
  if (["approval_pending", "approved_pending_payment", "partially_paid", "approved_pending_disbursement", "partially_disbursed"].includes(value)) return "warning" as const;
  return "default" as const;
}

function formatLedgerMoney(amountYuan: string | null | undefined, amountCents: string): string {
  if (amountYuan != null && amountYuan.trim() !== "") {
    return formatYuanDisplay(amountYuan);
  }
  return formatCentsDisplay(amountCents);
}

const ONLINE_LOAN_DISBURSABLE_STATUSES = new Set([
  "approved_pending_disbursement",
  "partially_disbursed"
]);
const ONLINE_EXPENSE_PAYABLE_STATUSES = new Set([
  "approved_pending_payment",
  "partially_paid"
]);

function settledAmount(row: UnifiedExpenseWorkbenchRow) {
  if (row.isOfflineBackfill) {
    if (row.status !== "disbursed") {
      return "¥0.00";
    }
    return `¥${centsTextToYuanText(row.fundedAmountCents)}`;
  }
  const funded = BigInt(row.fundedAmountCents);
  const refunded = row.claimType === "loan" ? 0n : BigInt(row.refundedAmountCents ?? "0");
  const netFunded = funded > refunded ? funded - refunded : 0n;
  return `¥${centsTextToYuanText((BigInt(row.loanOffsetAmountCents) + netFunded).toString())}`;
}

function outstandingAmount(row: UnifiedExpenseWorkbenchRow) {
  // 线下已付补录属于历史已付单据，公司无待付余额（员工未清借款属公司应收，不得计入公司待付金额；已冲销单据亦不得残余待付）
  if (row.isOfflineBackfill) {
    return "¥0.00";
  }
  if (row.claimType === "loan") {
    if (!ONLINE_LOAN_DISBURSABLE_STATUSES.has(row.status)) {
      return "¥0.00";
    }
    const remaining =
      BigInt(row.requestedAmountCents) -
      BigInt(row.fundedAmountCents) -
      BigInt(row.voidedRemainingAmountCents ?? "0");
    return `¥${centsTextToYuanText((remaining > 0n ? remaining : 0n).toString())}`;
  }
  if (!ONLINE_EXPENSE_PAYABLE_STATUSES.has(row.status)) {
    return "¥0.00";
  }
  const funded = BigInt(row.fundedAmountCents);
  const refunded = BigInt(row.refundedAmountCents ?? "0");
  const cappedRefund = refunded > funded ? funded : refunded;
  const remaining = BigInt(row.companyPayableAmountCents) - BigInt(row.fundedAmountCents) + cappedRefund;
  return `¥${centsTextToYuanText((remaining > 0n ? remaining : 0n).toString())}`;
}

function dateTime(value: string | null | undefined) {
  return formatBeijingDateTime(value, { seconds: true, emptyText: "—" });
}

function submittedDateTime(row: UnifiedExpenseWorkbenchRow) {
  return formatBeijingDateTime(row.createdAt || row.submittedAt || null, { emptyText: "—" });
}

function isExternalExpenseApplicant(row: UnifiedExpenseWorkbenchRow): boolean {
  return row.applicantUserId === null || Boolean(row.isExternalApplicant);
}

function hasProxyApplicant(row: UnifiedExpenseWorkbenchRow): boolean {
  const applicant = (row.applicantName ?? "").trim();
  const handler = (row.handledByName ?? "").trim();
  if (!applicant) return false;
  return applicant !== handler || isExternalExpenseApplicant(row);
}

function rowDetailLocation(row: UnifiedExpenseWorkbenchRow) {
  if (row.isOfflineBackfill && row.offlineBackfillId) {
    return `/线下已付补录/${encodeURIComponent(row.offlineBackfillId)}`;
  }
  return `/费用与报销/${encodeURIComponent(row.id)}`;
}

function saveExpenseLedgerPosition(claimId: string) {
  const userId = auth.user?.id;
  if (!userId || !claimId) return;
  const expenseLedgerPosition: ExpenseLedgerPosition = {
    userId,
    claimId,
    tab: view.value,
    query: queryParams(currentPage.value),
    sort: tableSort.value ? { ...tableSort.value } : null,
    filtersExpanded: filtersExpanded.value,
    scrollTop: window.scrollY
  };
  try {
    window.history.replaceState(
      { ...(window.history.state ?? {}), expenseLedgerPosition },
      ""
    );
  } catch {
    // 忽略受限 history 状态写入失败
  }
}

function openRowById(id: string) {
  if (id.startsWith("offline:")) {
    openRouteInNewTab(router, `/线下已付补录/${encodeURIComponent(id.slice("offline:".length))}`);
    return;
  }
  saveExpenseLedgerPosition(id);
  void router.push(`/费用与报销/${encodeURIComponent(id)}`);
}

const createClaimLocation = computed(() =>
  claimType.value
    ? { path: "/费用与报销工作台/新建", query: { type: claimType.value } }
    : "/费用与报销工作台/新建"
);

function queryParams(page = currentPage.value): ExpenseClaimLedgerQuery {
  const serverView: ExpenseClaimWorkbenchView =
    view.value === "offline_backfill" ? "all" : view.value;
  return {
    view: serverView,
    claimType: claimType.value || undefined,
    page: view.value === "offline_backfill" ? 1 : page,
    pageSize,
    projectId: projectId.value || undefined,
    dateFrom: dateFrom.value || undefined,
    dateTo: dateTo.value || undefined,
    status: status.value || undefined,
    keyword: keyword.value.trim() || undefined,
    sort: tableSort.value
      ? `${tableSort.value.key === "requestedAmount" ? "requestedAmountCents" : tableSort.value.key}:${tableSort.value.direction}`
      : undefined
  };
}

function handlePageChange(page: number) {
  if (isOfflineBackfillTab.value) {
    currentPage.value = Math.min(Math.max(1, page), totalPages.value);
    return;
  }
  void loadWorkbench(page);
}

async function loadWorkbench(page = 1) {
  const request = ++latestRequest;
  const query = queryParams(page);
  const nextAppliedOffline = {
    projectId: projectId.value,
    keyword: keyword.value.trim(),
    claimType: claimType.value,
    dateFrom: dateFrom.value,
    dateTo: dateTo.value,
    status: status.value
  };
  appliedOfflineFilters.value = nextAppliedOffline;
  loading.value = true;
  loadError.value = "";
  offlineLoadError.value = "";
  try {
    const [ledgerSettled, offlineSettled] = await Promise.allSettled([
      fetchExpenseClaimLedger(query),
      canViewOfflineBackfills.value
        ? fetchOfflinePaidBackfills({
          projectId: query.projectId,
          keyword: query.keyword
        })
        : Promise.resolve({ items: [] as OfflineBackfillListItem[], canCreate: false })
    ]);
    if (request !== latestRequest) return;

    if (offlineSettled.status === "fulfilled") {
      offlineBackfillItems.value = offlineSettled.value.items;
      offlineLoadError.value = "";
    } else {
      offlineBackfillItems.value = [];
      offlineLoadError.value = formatUnknownApiError(
        offlineSettled.reason,
        "线下已付补录记录读取失败"
      );
    }

    if (ledgerSettled.status === "fulfilled") {
      const result = ledgerSettled.value;
      rows.value = result.rows;
      total.value = result.pagination.total;
      summary.value = {
        ...result.summary,
        completed: result.summary.completed ?? 0,
        ended: result.summary.ended ?? 0
      };
      if (isOfflineBackfillTab.value) {
        const offlineLastPage = Math.max(1, Math.ceil(filteredOfflineRows.value.length / pageSize));
        currentPage.value = Math.min(Math.max(1, page), offlineLastPage);
      } else {
        const lastPage = Math.max(1, result.pagination.totalPages);
        if (page > lastPage) {
          await loadWorkbench(lastPage);
          return;
        }
        currentPage.value = result.pagination.page;
      }
    } else {
      loadError.value = formatUnknownApiError(ledgerSettled.reason, "费用与报销台账读取失败");
      if (isOfflineBackfillTab.value) {
        const offlineLastPage = Math.max(1, Math.ceil(filteredOfflineRows.value.length / pageSize));
        currentPage.value = Math.min(Math.max(1, page), offlineLastPage);
      }
    }
  } finally {
    if (request === latestRequest) loading.value = false;
  }
  if (request !== latestRequest || (!pendingReturnFocus && pendingReturnScrollTop === undefined) || activeLoadError.value) return;
  // The router focuses main content first after navigation.
  await new Promise<void>((ready) => window.setTimeout(ready, 0));
  if (request !== latestRequest) return;
  const scrollTarget = pendingReturnScrollTop;
  pendingReturnScrollTop = undefined;
  const focusId = pendingReturnFocus;
  pendingReturnFocus = undefined;
  if (focusId) {
    const rowLink = Array.from(results.value?.querySelectorAll<HTMLElement>("[data-expense-claim-id]") ?? [])
      .find(link => link.dataset.expenseClaimId === focusId && link.getClientRects().length);
    const rowIndex = rows.value.findIndex(row => row.id === focusId);
    const mobileAction = rowIndex === -1 ? undefined : mobileResults.value?.querySelectorAll("article button")[rowIndex];
    (rowLink ?? (mobileAction instanceof HTMLElement && mobileAction.getClientRects().length ? mobileAction : undefined)
      ?? searchField.value?.querySelector("input"))?.focus({ preventScroll: scrollTarget !== undefined });
  }
  if (scrollTarget !== undefined) {
    window.scrollTo({ top: scrollTarget, behavior: "auto" });
  }
}

function resetFilters() {
  projectId.value = "";
  dateFrom.value = "";
  dateTo.value = "";
  keyword.value = "";
  status.value = "";
  claimType.value = "";
  sortQuery.value = "";
  tablePrefs.setQuery("");
  tablePrefs.setSort({ ...DEFAULT_EXPENSE_SORT });
  lastEffectiveSort = { ...DEFAULT_EXPENSE_SORT };
  void loadWorkbench(1);
}

function onSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextExpenseSort(parseSortContext(context), lastEffectiveSort);
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tableSort.value ? { ...tableSort.value } : { ...DEFAULT_EXPENSE_SORT };
  sortQuery.value = serializeSortQuery(tableSort.value);
  void loadWorkbench(1);
}

function onResetPreferences() {
  lastEffectiveSort = tableSort.value ? { ...tableSort.value } : { ...DEFAULT_EXPENSE_SORT };
  sortQuery.value = "";
  void loadWorkbench(1);
}

const EXPORT_COLUMN_KEY_MAP: Record<string, string> = {
  requestedAmount: "requestedAmountYuan",
  settledAmount: "settledAmountYuan",
  outstandingAmount: "outstandingAmountYuan",
  createdAt: "createdAtIso",
  updatedAt: "updatedAtIso"
};

async function confirmExport() {
  exporting.value = true;
  exportError.value = "";
  try {
    const mappedColumns = exportVisibleColumnKeys.value.map(
      (key) => EXPORT_COLUMN_KEY_MAP[key] ?? key
    );
    await downloadExpenseClaimLedger({
      ...queryParams(1),
      columns: mappedColumns.join(",")
    });
    showExport.value = false;
  } catch (cause) {
    exportError.value = formatUnknownApiError(cause, "导出费用与报销台账失败");
  } finally {
    exporting.value = false;
  }
}

watch(view, (nextView) => {
  if (syncingExternalExpenseQuery) return;
  if (nextView === "offline_backfill") {
    currentPage.value = 1;
    void loadWorkbench(1);
    return;
  }
  void loadWorkbench(1);
});
watch(canViewOfflineBackfills, (allowed) => {
  if (!allowed) {
    offlineBackfillItems.value = [];
    offlineLoadError.value = "";
    if (view.value === "offline_backfill") {
      view.value = "all";
    }
  }
});
watch(filteredOfflineRows, (nextRows) => {
  if (!isOfflineBackfillTab.value) return;
  const maxPage = Math.max(1, Math.ceil(nextRows.length / pageSize));
  if (currentPage.value > maxPage) {
    currentPage.value = maxPage;
  }
});
watch(claimType, () => {
  if (!syncingExternalExpenseQuery) void loadWorkbench(1);
});
watch(keyword, (nextKeyword) => {
  tablePrefs.setQuery(nextKeyword);
});
watch(tablePrefs.storageKey, () => {
  lastEffectiveSort = tableSort.value ? { ...tableSort.value } : { ...DEFAULT_EXPENSE_SORT };
});
onMounted(async () => {
  void loadWorkbench(currentPage.value);
  try {
    projects.value = await fetchProjects();
  } catch {
    projects.value = [];
  }
});
</script>

<template>
  <JgWorkbenchShell
    class="jg-responsive-ledger expense-claim-workbench"
    title="费用与报销工作台"
  >
    <template #actions>
      <JgBusinessRecordLink
        v-if="view === 'pending_funds' && canOpenFundsBatchPayment"
        :to="{ path: '/统一资金办理工作台', query: { view: 'pending_funds', source: 'expense_reimbursement' } }"
        appearance="button-outline"
        size="small"
        label="去合并登记报销实付"
      />
      <t-button
        v-if="!isOfflineBackfillTab"
        variant="outline"
        size="small"
        @click="showExport = true"
      >
        导出当前筛选
      </t-button>
      <JgBusinessRecordLink
        v-if="canCreateOfflineBackfill"
        to="/线下已付补录/新建"
        appearance="button-outline"
        size="small"
        label="补录线下已付单据"
      />
      <JgBusinessRecordLink
        v-if="canCreateExpenseClaim"
        :to="createClaimLocation"
        appearance="button-primary"
        size="small"
        label="新建费用申请"
      />
    </template>

    <section class="jg-ledger-card expense-ledger-card">
      <div class="jg-ledger-card__tabs expense-ledger-card__head">
        <div
          class="expense-claim-workbench__views"
          role="group"
          aria-label="办理视图"
        >
          <t-button
            v-for="option in viewOptions"
            :key="option.value"
            variant="text"
            size="small"
            :class="['expense-view-tab', { 'expense-view-tab--active': view === option.value }]"
            :aria-pressed="view === option.value"
            :disabled="loading"
            @click="view = option.value"
          >
            {{ option.label }} {{ option.value === "offline_backfill" && offlineLoadError ? "!" : viewCountByKey[option.value] }}
          </t-button>
        </div>
      </div>

      <div class="jg-ledger-card__toolbar expense-ledger-toolbar">
        <div class="expense-claim-workbench__toolbar-row">
          <div class="expense-claim-workbench__quick-filters">
            <label class="expense-claim-workbench__filter-field expense-claim-workbench__filter-field--type">
              <span class="sr-only">业务类型</span>
              <t-select
                v-model="claimType"
                aria-label="业务类型"
                :options="claimTypeOptions"
              />
            </label>
            <label class="expense-claim-workbench__filter-field expense-claim-workbench__filter-field--project">
              <span class="sr-only">项目或使用单位</span>
              <t-select
                v-model="projectId"
                aria-label="按项目或使用单位筛选"
                :options="[{ label: '全部项目或使用单位', value: '' }, ...projects.map((project) => ({ label: project.name, value: project.id }))]"
              />
            </label>
            <label
              ref="searchField"
              class="expense-claim-workbench__filter-field expense-claim-workbench__filter-field--keyword"
            >
              <span class="sr-only">关键词</span>
              <t-input
                v-model="keyword"
                aria-label="关键词"
                clearable
                placeholder="编号、事由、报销人、收款对象"
                @enter="loadWorkbench(1)"
              />
            </label>
          </div>
          <div class="expense-claim-workbench__filter-actions">
            <t-button
              variant="outline"
              size="small"
              :loading="loading"
              @click="loadWorkbench(1)"
            >
              查询
            </t-button>
            <t-button
              variant="outline"
              size="small"
              :aria-expanded="filtersExpanded"
              aria-controls="expense-ledger-advanced-filters"
              @click="filtersExpanded = !filtersExpanded"
            >
              {{ filtersExpanded ? "收起筛选" : "更多筛选" }}
            </t-button>
            <t-button
              v-if="filtersExpanded || keyword || projectId || status || claimType || dateFrom || dateTo"
              variant="text"
              size="small"
              @click="resetFilters"
            >
              重置筛选
            </t-button>
          </div>
        </div>
        <div
          v-show="filtersExpanded"
          id="expense-ledger-advanced-filters"
          class="expense-claim-workbench__advanced-filters"
        >
          <label class="expense-claim-workbench__filter-field">
            <span>开始日期</span>
            <t-date-picker
              v-model="dateFrom"
              value-type="YYYY-MM-DD"
              aria-label="开始日期"
              clearable
            />
          </label>
          <label class="expense-claim-workbench__filter-field">
            <span>结束日期</span>
            <t-date-picker
              v-model="dateTo"
              value-type="YYYY-MM-DD"
              aria-label="结束日期"
              clearable
            />
          </label>
          <label class="expense-claim-workbench__filter-field">
            <span>状态</span>
            <t-select
              v-model="status"
              aria-label="状态"
              :options="statusOptions"
            />
          </label>
        </div>
      </div>

      <div
        v-if="isOfflineBackfillTab"
        class="expense-mobile-wrap"
      >
        <t-alert
          theme="info"
          :close="false"
          message="本页签独立展示线下已付补录单据（不与线上费用申请混排分页）；如需导出线下补录明细，请前往「资金账户 → 流水与核对记录」导出。"
        />
      </div>

      <JgResultState
        :loading="loading"
        :has-results="displayRows.length > 0"
        :error="activeLoadError"
        :empty-title="isOfflineBackfillTab ? '当前条件下暂无线下已付补录记录' : '当前条件下暂无费用申请'"
        :empty-description="emptyClaimDescription"
        :empty-actions="emptyClaimActions"
        @retry="loadWorkbench(currentPage)"
      >
        <div
          v-if="isCompact"
          ref="mobileResults"
          class="jg-mobile-record-list expense-mobile-wrap"
        >
          <BusinessMobileCards
            :items="mobileRows"
            :loading="loading"
            @open="openRowById"
          />
        </div>
        <div
          v-else
          ref="results"
          class="jg-desktop-record-list"
        >
          <JgLedgerTable
            scroll-mode="viewport"
            row-key="id"
            size="small"
            table-width-mode="wide"
            :preferences="tablePrefs"
            :data="displayRows"
            :foot-data="expensePageFootData"
            :loading="loading"
            @sort-change="onSortChange"
            @reset-preferences="onResetPreferences"
          >
            <template #code="{ row }">
              <div class="expense-code-cell">
                <JgBusinessRecordLink
                  :new-tab="Boolean(row.isOfflineBackfill)"
                  :to="rowDetailLocation(row)"
                  :label="row.code"
                  :data-expense-claim-id="row.id"
                  mono
                  @click="if (!row.isOfflineBackfill) saveExpenseLedgerPosition(row.id);"
                />
                <t-tag
                  v-if="row.isOfflineBackfill"
                  theme="warning"
                  variant="light"
                  size="small"
                >
                  线下补录
                </t-tag>
              </div>
            </template>
            <template #reason="{ row }">
              <JgLedgerSummaryCell :text="row.reason" />
            </template>
            <template #handledByName="{ row }">
              <div class="expense-handler-cell">
                <span class="expense-handler-cell__primary">{{ row.handledByName || "—" }}</span>
                <span
                  v-if="hasProxyApplicant(row)"
                  class="expense-handler-cell__sub"
                >
                  申请人：{{ row.applicantName }}
                  <t-tag
                    v-if="isExternalExpenseApplicant(row)"
                    size="small"
                    variant="light"
                    theme="warning"
                  >
                    非系统内人员
                  </t-tag>
                </span>
              </div>
            </template>
            <template #applicantName="{ row }">
              <div class="expense-applicant-cell">
                <span>{{ row.applicantName }}</span>
                <t-tag
                  v-if="isExternalExpenseApplicant(row)"
                  size="small"
                  variant="light"
                  theme="warning"
                >
                  非系统内人员
                </t-tag>
              </div>
            </template>
            <template #claimTypeLabel="{ row }">
              {{ row.isOfflineBackfill ? row.claimTypeLabel : claimTypeLabel(row.claimType) }}
            </template>
            <template #requestedAmount="{ row }">
              <span class="expense-amount expense-amount--strong">{{ formatLedgerMoney(row.requestedAmountYuan, row.requestedAmountCents) }}</span>
            </template>
            <template #settledAmount="{ row }">
              <span class="expense-amount">{{ settledAmount(row) }}</span>
            </template>
            <template #outstandingAmount="{ row }">
              <span class="expense-amount">{{ outstandingAmount(row) }}</span>
            </template>
            <template #statusLabel="{ row }">
              <div class="expense-status-cell">
                <JgStatusTag
                  :label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
                  :tone="statusTone(row.status, Boolean(row.latestRejection))"
                />
                <small
                  v-if="row.latestRejection"
                  class="expense-status-cell__rejection"
                  :title="`${row.latestRejection.nodeName}·${row.latestRejection.actorName}：${row.latestRejection.comment || '已驳回'}`"
                >
                  {{ row.latestRejection.actorName }}：{{ row.latestRejection.comment || "已驳回，请修改" }}
                </small>
              </div>
            </template>
            <template #pendingApproverNames="{ row }">
              <JgPendingHandlerCell
                :names="row.currentHandlerNames"
                :mode="row.currentHandlerMode"
                :subtitle="row.currentHandlerSubtitle"
                :fallback="row.pendingApproverNames || row.currentNodeName"
                :my-approval-turn-state="row.myApprovalTurnState"
                :nodes-ahead-count="row.nodesAheadCount"
                :my-upcoming-node-name="row.myUpcomingNodeName"
              />
            </template>
            <template #currentNodeName="{ row }">
              {{ sanitizeLedgerDisplayText(row.currentNodeName, "—") }}
            </template>
            <template #returnReason="{ row }">
              <JgLedgerSummaryCell :text="row.returnReason" />
            </template>
            <template #createdAt="{ row }">
              <span class="jg-mono-code">{{ submittedDateTime(row) }}</span>
            </template>
            <template #updatedAt="{ row }">
              <span class="jg-mono-code">{{ dateTime(row.updatedAt) }}</span>
            </template>
            <template #operation="{ row }">
              <t-space size="small">
                <JgBusinessRecordLink
                  :new-tab="Boolean(row.isOfflineBackfill)"
                  :to="rowDetailLocation(row)"
                  label="查看详情"
                  @click="if (!row.isOfflineBackfill) saveExpenseLedgerPosition(row.id);"
                />
              </t-space>
            </template>
          </JgLedgerTable>
        </div>
      </JgResultState>

      <footer class="jg-ledger-card__footer expense-ledger-footer">
        <span>共 {{ displayTotal }} 条 · 第 {{ currentPage }} / {{ totalPages }} 页</span>
        <t-pagination
          v-if="displayTotal > pageSize"
          size="small"
          :current="currentPage"
          :page-size="pageSize"
          :total="displayTotal"
          :total-content="false"
          @current-change="handlePageChange"
        />
      </footer>
    </section>

    <p
      v-if="exportError"
      class="expense-claim-workbench__error"
      role="alert"
    >
      {{ exportError }}
    </p>

    <LedgerExportDialog
      v-model:visible="showExport"
      title="导出费用与报销台账"
      :row-count="total"
      :filters="exportFilters"
      :columns="exportColumnOptions"
      :visible-column-keys="exportVisibleColumnKeys"
      :busy="exporting"
      @confirm="confirmExport"
    />
  </JgWorkbenchShell>
</template>

<style scoped>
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

.expense-ledger-card__head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.expense-claim-workbench__views {
  display: flex;
  align-items: stretch;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.expense-view-tab {
  position: relative;
  height: 44px;
  padding-inline: var(--jg-space-sm);
  border-radius: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.expense-view-tab--active {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
}

.expense-view-tab--active::after {
  content: "";
  position: absolute;
  left: var(--jg-space-sm);
  right: var(--jg-space-sm);
  bottom: 0;
  height: 2px;
  background: var(--jg-color-brand);
}

.expense-ledger-toolbar {
  display: grid;
  gap: var(--jg-space-sm);
}

.expense-claim-workbench__toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
  width: 100%;
}

.expense-claim-workbench__quick-filters {
  display: flex;
  flex: 1 1 480px;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.expense-claim-workbench__filter-field--type {
  flex: 0 1 168px;
  min-width: 152px;
}

.expense-claim-workbench__filter-field--project {
  flex: 0 1 220px;
  min-width: 168px;
}

.expense-claim-workbench__filter-field--keyword {
  flex: 1 1 260px;
}

.expense-claim-workbench__advanced-filters {
  display: grid;
  align-items: end;
  min-width: 0;
  width: 100%;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding-top: var(--jg-space-xs);
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
}

.expense-claim-workbench__filter-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-workbench__filter-field :deep(.t-date-picker),
.expense-claim-workbench__filter-field :deep(.t-select__wrap) {
  width: 100%;
  min-width: 0;
}

.expense-claim-workbench__filter-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.expense-handler-cell {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.expense-handler-cell__primary {
  color: var(--jg-color-text-primary);
}

.expense-handler-cell__sub {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-ledger-card :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.expense-ledger-card :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}

.expense-code-cell,
.expense-applicant-cell {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.expense-amount {
  font-variant-numeric: tabular-nums;
  color: var(--jg-color-text-secondary);
}

.expense-amount--strong {
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.expense-status-cell {
  display: grid;
  gap: var(--jg-space-xs);
  justify-items: start;
}

.expense-status-cell__rejection {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
  line-height: 1.35;
}

.expense-mobile-wrap {
  padding: var(--jg-space-sm);
}

.expense-ledger-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.expense-claim-workbench__error {
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

@media (max-width: 767px) {
  .expense-claim-workbench__filter-field,
  .expense-claim-workbench__filter-field--type,
  .expense-claim-workbench__filter-field--project,
  .expense-claim-workbench__filter-field--keyword {
    flex-basis: 100%;
    min-width: 0;
  }
}
</style>
