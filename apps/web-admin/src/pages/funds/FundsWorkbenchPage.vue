<script setup lang="ts">
import BatchSelectionActionBar from "../../components/BatchSelectionActionBar.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { TableSort } from "tdesign-vue-next";
import {
  MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE,
  MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE,
  hasNavigationEntryAccess,
  normAcct,
  normName,
  normPhone
} from "@jiangkong/shared-domain";
import { fetchProjects, type ProjectOptionReadModel } from "../../api/core-flow-read.api";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode
} from "../../api/project-operating-profile.api";
import {
  fetchFundsWorkbench,
  type FundsWorkbenchItem,
  type FundsWorkbenchSort,
  type FundsWorkbenchSource,
  type FundsWorkbenchView
} from "../../api/funds-workbench.api";
import { formatUnknownApiError } from "../../api/error-message";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import JgAmount from "../../components/JgAmount.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../components/JgMobileRecordCard.vue";
import JgPartyPair from "../../components/JgPartyPair.vue";
import JgPaymentPriorityControl from "../../components/JgPaymentPriorityControl.vue";
import type { PaymentQueuePriorityResponse } from "../../api/payment-queue-priority.api";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import { hasUpcomingApprovalTurn } from "../../components/jg-pending-handler.helpers";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import PublicCashCustodianSetupAlert from "../../components/PublicCashCustodianSetupAlert.vue";
import {
  isSummaryRiskTag,
  normalizeSummaryTags,
  resolveApprovalPeopleSummary
} from "../../lib/document-summary-display";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  sanitizeLedgerDisplayText
} from "../../lib/ledger-plain-text";
import { formatCentsDisplay } from "../../lib/money";
import {
  resolveFundsWorkbenchPayeeDisplay,
  resolveFundsWorkbenchPayerDisplay
} from "../../lib/expense-payee-display";
import { formatBeijingDateTime } from "../../lib/date-display";
import { resolveCanonicalProjectIdQuery } from "../../lib/use-url-table-query";
import {
  isFinanceAccountantOnly,
  isFinanceDirectorOnly,
  resolveEffectiveRoleKeys,
  resolvePaymentSubmitLabel
} from "../../lib/payment-execution-role";
import { useAuthStore } from "../../auth/auth.store";
import {
  compareBigIntCents,
  compareIsoTimestamp,
  parseTableSortContext,
  resolveNextDefaultDescSort
} from "./fund-table-sort.helpers";

const route = useRoute();
const router = useRouter();
const isCompact = useCompactViewport();
const auth = useAuthStore();
const effectiveRoles = computed(() => resolveEffectiveRoleKeys(auth.user));
const accountantReadOnly = computed(() => isFinanceAccountantOnly(effectiveRoles.value));
const isDirectorProxyRole = computed(() => isFinanceDirectorOnly(effectiveRoles.value));
function rowCanRecordPayment(row: FundsWorkbenchItem): boolean {
  return Boolean(row.canRecordPayment) && !accountantReadOnly.value;
}
function rowPaymentActionLabel(row: FundsWorkbenchItem): string {
  const isPublicCashRow = row.payerName === "公共现金" || row.payerName === "公共现金（现金账户）";
  return resolvePaymentSubmitLabel("登记实付", isDirectorProxyRole.value && !isPublicCashRow);
}
const canRegisterConstructionPayment = computed(() =>
  effectiveRoles.value.some((role) =>
    ["comprehensive_director", "finance_director"].includes(role)
  )
);
const canOpenCompanyTransferLedger = computed(() =>
  hasNavigationEntryAccess(
    "company_transfer_ledger",
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  )
);
const canOpenFundFlow = computed(() =>
  hasNavigationEntryAccess(
    "fund_flow",
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  )
);
const fundFlowRouteLocation = computed(() =>
  selectedProjectId.value
    ? { path: "/资金流水", query: { projectId: selectedProjectId.value } }
    : "/资金流水"
);
const VALID_FUNDS_VIEWS: readonly FundsWorkbenchView[] = [
  "all",
  "pending_action",
  "in_progress",
  "pending_funds",
  "partial_payment",
  "pending_refund",
  "pending_evidence",
  "completed"
];
const VALID_FUNDS_SOURCES: readonly FundsWorkbenchSource[] = [
  "all",
  "contract_payment",
  "spot_procurement_payment",
  "expense_reimbursement",
  "incidental_expense",
  "loan_disbursement"
];
const initialView = VALID_FUNDS_VIEWS.includes(route.query.view as FundsWorkbenchView)
  ? (route.query.view as FundsWorkbenchView)
  : "all";
const initialSource = VALID_FUNDS_SOURCES.includes(route.query.source as FundsWorkbenchSource)
  ? (route.query.source as FundsWorkbenchSource)
  : "all";
const view = ref<FundsWorkbenchView>(initialView);
const source = ref<FundsWorkbenchSource>(initialSource);
const selectedProjectId = ref(resolveCanonicalProjectIdQuery(route.query));
watch(
  () => [route.query.projectId, route.query.project] as const,
  ([rawProjectId, rawLegacyProject]) => {
    const nextProjectId = resolveCanonicalProjectIdQuery({
      projectId: rawProjectId,
      project: rawLegacyProject
    });
    if (nextProjectId !== selectedProjectId.value) {
      selectedProjectId.value = nextProjectId;
      page.value = 1;
    }
  }
);
const selectedProjectSelfOperated = ref(false);
let projectProfileLoadSeq = 0;
const keyword = ref("");
const priorityFilter = ref<"" | "urgent" | "hide_deferred">("");
const priorityFilterOptions = [
  { label: "全部优先级", value: "" },
  { label: "只看优先付", value: "urgent" },
  { label: "隐藏可暂缓", value: "hide_deferred" }
];
const page = ref(1);
const pageSize = ref(20);
const projects = ref<ProjectOptionReadModel[]>([]);
const loading = ref(false);
const loadError = ref("");
const rows = ref<FundsWorkbenchItem[]>([]);
const counts = ref<Record<FundsWorkbenchView, number> | null>(null);
const publicCashCustodySetupRequired = ref(false);

const viewOptions = [
  { label: "全部", value: "all" },
  { label: "待我办理", value: "pending_action" },
  { label: "审批中", value: "in_progress" },
  { label: "已批待付", value: "pending_funds" },
  { label: "部分支付", value: "partial_payment" },
  { label: "待退款处理", value: "pending_refund" },
  { label: "待补凭证", value: "pending_evidence" },
  { label: "已完成", value: "completed" }
];
const workbenchTabs = computed(() =>
  viewOptions.map((option) => ({
    value: option.value,
    label: option.label,
    count: counts.value ? counts.value[option.value as FundsWorkbenchView] : undefined
  }))
);
const sourceOptions = [
  { label: "全部来源", value: "all" },
  { label: "合同付款", value: "contract_payment" },
  { label: "零星材料付款", value: "spot_procurement_payment" },
  { label: "费用报销补付", value: "expense_reimbursement" },
  { label: "无合同直付", value: "incidental_expense" },
  { label: "借款放款", value: "loan_disbursement" }
];
const projectOptions = computed(() => {
  const map = new Map<string, string>();
  for (const project of projects.value) {
    map.set(project.id, `${project.code} · ${project.name}`);
  }
  for (const row of rows.value) {
    if (row.project && !map.has(row.project.id)) {
      map.set(row.project.id, `${row.project.code} · ${row.project.name}`);
    }
  }
  return [
    { label: "全部项目", value: "" },
    ...[...map.entries()].map(([value, label]) => ({ value, label }))
  ];
});
const DEFAULT_FUNDS_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

// 首屏 7 列标准台账（总宽 52+248+214+136+140+128+172 = 1090px <= 1183px/1198px，1440/1280 均 0px 横向滚动且操作列完整无裁切）；其余原子列保留在列设置供按需勾选
const FUNDS_WORKBENCH_COLUMNS: JgLedgerColumnDefinition<FundsWorkbenchItem>[] = [
  { key: "selection", label: "选单", required: true, fixed: "left", defaultWidth: 52, align: "center", resizable: false },
  { key: "matterSummary", label: "事项与来源", required: true, defaultWidth: 248, minWidth: 210, cellRole: "full-name" },
  { key: "parties", label: "付款方 / 收款方", defaultVisible: true, defaultWidth: 214, minWidth: 188, cellRole: "full-name" },
  { key: "progress", label: "应付 / 已付（元）", defaultVisible: true, defaultWidth: 136, minWidth: 124, cellRole: "money", align: "right", sortable: true },
  { key: "handlerAndTime", label: "经办与提交", defaultVisible: true, defaultWidth: 140, minWidth: 124, cellRole: "short", sortable: true },
  { key: "status", label: "状态与待办", defaultVisible: true, defaultWidth: 128, minWidth: 112, cellRole: "full-name" },
  { key: "code", label: "业务编号", defaultVisible: false, defaultWidth: 160, cellRole: "code" },
  { key: "source", label: "来源", defaultVisible: false, defaultWidth: 140, cellRole: "short" },
  { key: "project", label: "项目 / 来源单据", defaultVisible: false, defaultWidth: 240, cellRole: "full-name" },
  { key: "reason", label: "付款事由", defaultVisible: false, defaultWidth: 280, cellRole: "summary" },
  { key: "payeeName", label: "收款对象", defaultVisible: false, defaultWidth: 170, cellRole: "full-name" },
  { key: "payerName", label: "我方付款主体", defaultVisible: false, defaultWidth: 170, cellRole: "full-name" },
  { key: "handlerName", label: "经办人", defaultVisible: false, defaultWidth: 140, cellRole: "short" },
  { key: "purchaserName", label: "采购人", defaultVisible: false, defaultWidth: 120, cellRole: "short" },
  { key: "currentHandler", label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, defaultVisible: false, defaultWidth: 160, cellRole: "short" },
  { key: "createdAt", label: "提交时间", defaultVisible: false, defaultWidth: 165, cellRole: "time", sortable: true },
  { key: "updatedAt", label: "更新时间", defaultVisible: false, defaultWidth: 165, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 172, minWidth: 164, cellRole: "actions", resizable: false }
];

const tablePrefs = useTablePreferences<FundsWorkbenchItem>({
  pageId: "funds-workbench",
  schemaVersion: 6,
  userId: () => auth.user?.id,
  columns: FUNDS_WORKBENCH_COLUMNS,
  defaultSort: DEFAULT_FUNDS_SORT
});

let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_FUNDS_SORT };

function resolveFundsSortParam(sortState: PersonalTableSort | null): FundsWorkbenchSort {
  const active = sortState ?? DEFAULT_FUNDS_SORT;
  const dir = active.direction === "asc" ? "asc" : "desc";
  if (active.key === "updatedAt") return `updatedAt:${dir}`;
  if (active.key === "progress") return `amount:${dir}`;
  return `createdAt:${dir}`;
}

function handleSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextDefaultDescSort(
    parseTableSortContext(context),
    lastEffectiveSort,
    DEFAULT_FUNDS_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_FUNDS_SORT };
  page.value = 1;
  void loadWorkbench();
}

function handleResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_FUNDS_SORT };
  page.value = 1;
  void loadWorkbench();
}

function handlerText(row: FundsWorkbenchItem): string {
  return row.handlerName?.trim() || "—";
}

function applicantNoteText(row: FundsWorkbenchItem): string {
  const applicant = row.applicantName?.trim() || "";
  const handler = row.handlerName?.trim() || "";
  if (!applicant || applicant === handler) return "";
  return `申请人：${applicant}`;
}

function fundsPeopleSummary(row: FundsWorkbenchItem) {
  return resolveApprovalPeopleSummary({
    handlerName: row.handlerName,
    applicantName: row.applicantName,
    purchaserName: row.purchaserName,
    businessType: row.source
  });
}

function fundsPartyLabels(row: FundsWorkbenchItem): { payerLabel: string; payeeLabel: string } {
  if (row.source === "expense_reimbursement") {
    return { payerLabel: "付款/承担方", payeeLabel: "收款/报销人" };
  }
  return { payerLabel: "付款方", payeeLabel: "收款方" };
}

function fundsMatterTitle(row: FundsWorkbenchItem): string {
  const reason = row.reason?.trim() || "";
  const material = row.materialSummary?.trim() || "";
  if (row.source === "spot_procurement_payment" && material) {
    if (reason && reason !== "零星材料付款" && !material.includes(reason) && !reason.includes(material)) {
      return `${material} · ${reason}`;
    }
    return material;
  }
  return reason || row.sourceDocument?.trim() || "—";
}

function fundsVisibleSummaryTags(row: FundsWorkbenchItem): string[] {
  const sourceText = sourceLabel(row.source);
  const rawTags = normalizeSummaryTags(row.summaryTags);
  const invoice = row.invoiceSummary?.trim() || "";
  if (invoice && !rawTags.some((tag) => tag === invoice || tag.includes(invoice))) {
    rawTags.push(invoice);
  }
  return rawTags.filter((tag) => tag !== sourceText).slice(0, 3);
}

function fundsScopeDisplayText(row: FundsWorkbenchItem): string {
  return row.project?.name?.trim() || "公司日常";
}

function shouldShowFundsScopeInMeta(row: FundsWorkbenchItem): boolean {
  if (row.project?.name?.trim()) return true;
  return !fundsVisibleSummaryTags(row).includes("公司日常");
}

function hasFundsPendingHandler(row: FundsWorkbenchItem): boolean {
  return Boolean(
    hasUpcomingApprovalTurn(row) ||
      (row.currentHandlerNames ?? []).some((name) => Boolean(name && name.trim())) ||
      row.currentHandlerSubtitle?.trim()
  );
}

function submittedAtText(row: FundsWorkbenchItem): string {
  return dateTime(row.createdAt || row.updatedAt);
}

const PENDING_PRIORITY_VIEWS: ReadonlySet<FundsWorkbenchView> = new Set([
  "pending_action",
  "pending_funds",
  "partial_payment"
]);

function paymentQueuePriorityRank(priority?: string | null): number {
  if (priority === "urgent") return 0;
  if (priority === "deferred") return 2;
  return 1;
}

const filteredRows = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  const matched = rows.value.filter((row) => {
    if (selectedProjectId.value && row.project?.id !== selectedProjectId.value) {
      return false;
    }
    if (priorityFilter.value === "urgent" && row.paymentPriority !== "urgent") {
      return false;
    }
    if (priorityFilter.value === "hide_deferred" && row.paymentPriority === "deferred") {
      return false;
    }
    if (!kw) return true;
    const haystack = [
      row.code,
      row.reason,
      row.sourceDocument,
      row.materialSummary ?? "",
      row.invoiceSummary ?? "",
      ...(row.summaryTags ?? []),
      row.payeeName ?? "",
      row.effectivePayeeName ?? "",
      row.payerName ?? "",
      row.handlerName ?? "",
      row.applicantName ?? "",
      row.purchaserName ?? "",
      row.project?.code ?? "",
      row.project?.name ?? "公司日常",
      row.statusLabel,
      sourceLabel(row.source)
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(kw);
  });

  const activeSort = tablePrefs.sort.value ?? DEFAULT_FUNDS_SORT;
  const isDefaultSort =
    activeSort.key === DEFAULT_FUNDS_SORT.key &&
    activeSort.direction === DEFAULT_FUNDS_SORT.direction;
  const applyPriorityTier = PENDING_PRIORITY_VIEWS.has(view.value) && isDefaultSort;
  const factor = activeSort.direction === "asc" ? 1 : -1;
  return [...matched].sort((left, right) => {
    if (applyPriorityTier) {
      const priorityDiff =
        paymentQueuePriorityRank(left.paymentPriority) -
        paymentQueuePriorityRank(right.paymentPriority);
      if (priorityDiff !== 0) return priorityDiff;
    }
    if (activeSort.key === "progress") {
      return compareBigIntCents(left.requestedAmountCents, right.requestedAmountCents) * factor;
    }
    if (activeSort.key === "updatedAt") {
      return compareIsoTimestamp(left.updatedAt, right.updatedAt) * factor;
    }
    return compareIsoTimestamp(left.createdAt || left.updatedAt, right.createdAt || right.updatedAt) * factor;
  });
});

const pagedRows = computed(() => {
  const start = (page.value - 1) * pageSize.value;
  return filteredRows.value.slice(start, start + pageSize.value);
});

const hasActiveFilters = computed(
  () =>
    source.value !== "all" ||
    Boolean(selectedProjectId.value) ||
    Boolean(priorityFilter.value) ||
    Boolean(keyword.value.trim())
);

function handleFundsPriorityUpdated(payload: PaymentQueuePriorityResponse) {
  rows.value = rows.value.map((row) => {
    if (
      row.paymentPriorityBusinessType === payload.businessType &&
      row.id === payload.businessId
    ) {
      return {
        ...row,
        paymentPriority: payload.priority,
        paymentPriorityNote: payload.note,
        paymentPriorityUpdatedByName: payload.updatedByName,
        paymentPriorityUpdatedAt: payload.updatedAt
      };
    }
    return row;
  });
}

const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (selectedProjectId.value) {
    const label =
      projectOptions.value.find((option) => option.value === selectedProjectId.value)?.label ??
      "已选项目";
    chips.push({ key: "project", label: "项目", valueLabel: label });
  }
  if (source.value !== "all") {
    const label =
      sourceOptions.find((option) => option.value === source.value)?.label ??
      sanitizeLedgerDisplayText(source.value, "已选来源");
    chips.push({ key: "source", label: "来源", valueLabel: label });
  }
  if (priorityFilter.value) {
    const label =
      priorityFilterOptions.find((option) => option.value === priorityFilter.value)?.label ??
      priorityFilter.value;
    chips.push({ key: "priority", label: "优先级", valueLabel: label });
  }
  return chips;
});

const ledgerCountText = computed(() => {
  if (loading.value || loadError.value) return "";
  return hasActiveFilters.value
    ? `匹配 ${filteredRows.value.length} / ${rows.value.length} 条资金事项`
    : `共 ${filteredRows.value.length} 条资金事项`;
});

function resetFilters() {
  keyword.value = "";
  selectedProjectId.value = "";
  source.value = "all";
  priorityFilter.value = "";
  page.value = 1;
}

function removeFilterChip(key: string) {
  if (key === "project") selectedProjectId.value = "";
  if (key === "source") source.value = "all";
  if (key === "priority") priorityFilter.value = "";
  page.value = 1;
}

function handlePageChange(pageInfo: { current: number; pageSize: number }) {
  page.value = pageInfo.current;
  pageSize.value = pageInfo.pageSize;
}

const selectedMap = ref<Map<string, FundsWorkbenchItem>>(new Map());
const selectedRows = computed(() => [...selectedMap.value.values()]);
const selectedCount = computed(() => selectedRows.value.length);

function isEligibleBatchReimbursementRow(row: FundsWorkbenchItem): boolean {
  if (row.source !== "expense_reimbursement") return false;
  if (!rowCanRecordPayment(row)) return false;
  if (!["approved_pending_payment", "partially_paid"].includes(row.status)) return false;
  if (!row.remainingAmountCents) return false;
  try {
    return BigInt(row.remainingAmountCents) > 0n;
  } catch {
    return false;
  }
}

function rowBatchSelectionDisabledReason(row: FundsWorkbenchItem): string | null {
  if (selectedMap.value.has(row.id)) return null;
  if (row.source !== "expense_reimbursement") {
    return "仅员工费用报销补付单支持合并实付";
  }
  if (!["approved_pending_payment", "partially_paid"].includes(row.status) || row.remainingAmountCents === "0") {
    return "仅已批待付或部分支付的报销单可合并实付";
  }
  if (!rowCanRecordPayment(row)) {
    return "当前账号无本单实付权限";
  }
  if (!isEligibleBatchReimbursementRow(row)) {
    return "当前报销单不可合并实付";
  }
  const rowKey = row.payeeIdentityKey?.trim() || "";
  if (rowKey.startsWith("external:") && !normPhone(row.applicantPhoneSnapshot) && !normAcct(row.payeeBankAccountSnapshot)) {
    return "无账号收款人缺少联系电话和收款账号，不可合并实付";
  }
  if (selectedMap.value.size >= MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE) {
    return `单次合并实付最多支持 ${MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE} 张报销单`;
  }
  const anchor = selectedRows.value[0];
  if (!anchor) return null;

  const anchorKey = anchor.payeeIdentityKey?.trim() || "";
  if (!anchorKey || !rowKey || anchorKey !== rowKey) {
    return "仅支持同一收款人合并实付";
  }

  const rowAcct = normAcct(row.payeeBankAccountSnapshot);
  if (rowAcct) {
    const existingAcct = selectedRows.value
      .map((item) => normAcct(item.payeeBankAccountSnapshot))
      .find(Boolean);
    if (existingAcct && existingAcct !== rowAcct) {
      return "收款账号不一致，不可合并实付";
    }
  }

  const rowAcctName = normName(row.payeeAccountNameSnapshot);
  if (rowAcctName) {
    const existingAcctName = selectedRows.value
      .map((item) => normName(item.payeeAccountNameSnapshot))
      .find(Boolean);
    if (existingAcctName && existingAcctName !== rowAcctName) {
      return "收款户名不一致，不可合并实付";
    }
  }

  if (anchorKey.startsWith("external:")) {
    const rowPhone = normPhone(row.applicantPhoneSnapshot);
    if (rowPhone) {
      const existingPhone = selectedRows.value
        .map((item) => normPhone(item.applicantPhoneSnapshot))
        .find(Boolean);
      if (existingPhone && existingPhone !== rowPhone) {
        return "无账号收款人联系电话不一致，不可合并实付";
      }
    }
    const combined = [...selectedRows.value, row];
    const phones = combined.map((item) => normPhone(item.applicantPhoneSnapshot));
    const accts = combined.map((item) => normAcct(item.payeeBankAccountSnapshot));
    const allSamePhone = phones.every((p) => p.length > 0) && new Set(phones).size === 1;
    const allSameAcct = accts.every((a) => a.length > 0) && new Set(accts).size === 1;
    if (!allSamePhone && !allSameAcct) {
      return "无账号收款人须全部具备一致的联系电话或一致的收款账号，不可合并实付";
    }
  }

  return null;
}

function toggleBatchRowSelection(row: FundsWorkbenchItem, checked: boolean) {
  const next = new Map(selectedMap.value);
  if (!checked) {
    next.delete(row.id);
    selectedMap.value = next;
    return;
  }
  if (rowBatchSelectionDisabledReason(row)) return;
  next.set(row.id, row);
  selectedMap.value = next;
}

function clearBatchSelection() {
  if (selectedMap.value.size === 0) return;
  selectedMap.value = new Map();
}

const payeeQuickSelectGroups = computed(() => {
  const groups = new Map<string, { key: string; payeeName: string; items: FundsWorkbenchItem[] }>();
  for (const row of filteredRows.value) {
    if (!isEligibleBatchReimbursementRow(row)) continue;
    const key = row.payeeIdentityKey?.trim();
    const payeeName = row.effectivePayeeName?.trim() || row.payeeName?.trim() || "";
    if (!key || !payeeName) continue;
    const candidatePhone = normPhone(row.applicantPhoneSnapshot);
    const candidateAcct = normAcct(row.payeeBankAccountSnapshot);
    if (key.startsWith("external:") && !candidatePhone && !candidateAcct) continue;
    const group = groups.get(key) ?? { key, payeeName, items: [] };
    const candidateAcctName = normName(row.payeeAccountNameSnapshot);
    const existingAcct = group.items.map((item) => normAcct(item.payeeBankAccountSnapshot)).find(Boolean);
    const existingAcctName = group.items.map((item) => normName(item.payeeAccountNameSnapshot)).find(Boolean);
    if (candidateAcct && existingAcct && candidateAcct !== existingAcct) continue;
    if (candidateAcctName && existingAcctName && candidateAcctName !== existingAcctName) continue;
    if (key.startsWith("external:") && group.items.length > 0) {
      const existingPhone = group.items.map((item) => normPhone(item.applicantPhoneSnapshot)).find(Boolean);
      if (candidatePhone && existingPhone && candidatePhone !== existingPhone) continue;
      const combined = [...group.items, row];
      const phones = combined.map((item) => normPhone(item.applicantPhoneSnapshot));
      const accts = combined.map((item) => normAcct(item.payeeBankAccountSnapshot));
      const allSamePhone = phones.every((p) => p.length > 0) && new Set(phones).size === 1;
      const allSameAcct = accts.every((a) => a.length > 0) && new Set(accts).size === 1;
      if (!allSamePhone && !allSameAcct) continue;
    }
    if (group.items.length < MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE) {
      group.items.push(row);
    }
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((group) => group.items.length >= MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE)
    .map((group) => {
      const totalCents = group.items.reduce(
        (sum, item) => sum + BigInt(item.remainingAmountCents ?? "0"),
        0n
      );
      return {
        ...group,
        totalYuan: formatCentsDisplay(totalCents)
      };
    });
});

function selectAllByPayeeGroup(items: FundsWorkbenchItem[]) {
  const next = new Map<string, FundsWorkbenchItem>();
  for (const item of items.slice(0, MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE)) {
    next.set(item.id, item);
  }
  selectedMap.value = next;
}

const batchSelectionSummaryText = computed(() => {
  if (!selectedRows.value.length) return "";
  const anchor = selectedRows.value[0]!;
  const payeeName = anchor.effectivePayeeName || anchor.payeeName || "同一收款人";
  const totalCents = selectedRows.value.reduce(
    (sum, item) => sum + BigInt(item.remainingAmountCents ?? "0"),
    0n
  );
  return `${payeeName} · 合并实付总额 ${formatCentsDisplay(totalCents)}`;
});

function startBatchPayment() {
  if (selectedRows.value.length < MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE) return;
  const claimIds = selectedRows.value.map((row) => row.id).join(",");
  void router.push({
    path: "/费用与报销/合并登记实付",
    query: { claimIds }
  });
}

function sourceLabel(value: FundsWorkbenchItem["source"]) {
  return ({ contract_payment: "合同付款", spot_procurement_payment: "零星材料付款", expense_reimbursement: "费用报销补付", incidental_expense: "无合同直付", loan_disbursement: "借款放款" } as Record<string, string>)[value];
}
const FUNDS_SUCCESS_STATUS_LABELS = new Set([
  "已完成",
  "已付款",
  "已结清",
  "已放款",
  "借款冲销完成",
  "已按实结清",
  "公司补付完成"
]);
const FUNDS_DANGER_STATUS_LABELS = new Set([
  "付款受阻",
  "审批驳回",
  "已驳回"
]);
const FUNDS_WARNING_STATUS_LABELS = new Set([
  "审批中",
  "已批待付",
  "部分支付",
  "部分支付（待补凭证）",
  "待退款处理",
  "待补凭证",
  "退回修改",
  "已退回"
]);

function statusTone(row: FundsWorkbenchItem) {
  const label = (row.statusLabel ?? "").trim();
  if (FUNDS_DANGER_STATUS_LABELS.has(label)) return "danger" as const;
  if (FUNDS_SUCCESS_STATUS_LABELS.has(label) || label.startsWith("已按实结清")) {
    return "success" as const;
  }
  if (row.pendingEvidence || FUNDS_WARNING_STATUS_LABELS.has(label)) {
    return "warning" as const;
  }
  return "default" as const;
}
function mobileFundsSubtitle(row: FundsWorkbenchItem): string {
  return [sourceLabel(row.source), ...fundsVisibleSummaryTags(row)]
    .filter(Boolean)
    .join(" · ");
}
function mobileFundsFacts(row: FundsWorkbenchItem): JgMobileRecordFact[] {
  const partyLabels = fundsPartyLabels(row);
  const people = fundsPeopleSummary(row);
  const facts: JgMobileRecordFact[] = [
    { key: "payer", label: partyLabels.payerLabel, value: resolveFundsWorkbenchPayerDisplay(row), fullWidth: true },
    { key: "payee", label: partyLabels.payeeLabel, value: resolveFundsWorkbenchPayeeDisplay(row), fullWidth: true },
    {
      key: "scope",
      label: row.project ? "所属项目" : "业务归属",
      value: row.project ? `${row.project.code} · ${row.project.name}` : "公司日常",
      fullWidth: true
    },
    { key: "handler", label: "经办人", value: people.peoplePrimaryText }
  ];
  if (people.showDistinctPurchaser) {
    facts.push({ key: "purchaser", label: "采购人", value: people.purchaserName });
  }
  if (people.showDistinctApplicant) {
    facts.push({ key: "applicant", label: people.applicantRoleLabel, value: people.applicantName });
  }
  facts.push({ key: "createdAt", label: "提交时间", value: submittedAtText(row), mono: true });
  return facts;
}
function dateTime(value: string) { return formatBeijingDateTime(value); }
function sourceLocation(row: FundsWorkbenchItem, autoOpenPayment = false) {
  const path = row.source === "contract_payment"
    ? `/付款管理/${encodeURIComponent(row.id)}`
    : row.source === "spot_procurement_payment"
      ? `/零星材料付款/${encodeURIComponent(row.id)}`
      : `/费用与报销/${encodeURIComponent(row.id)}`;
  if (!autoOpenPayment) {
    return path;
  }
  const query = row.source === "spot_procurement_payment"
    ? { tab: "current", openPayment: "1" }
    : { openPayment: "1" };
  return { path, query };
}
let fundsWorkbenchRequestSeq = 0;

async function loadWorkbench() {
  const reqSeq = ++fundsWorkbenchRequestSeq;
  loading.value = true;
  loadError.value = "";
  try {
    const result = await fetchFundsWorkbench({
      view: view.value,
      source: source.value,
      sort: resolveFundsSortParam(tablePrefs.sort.value)
    });
    if (reqSeq !== fundsWorkbenchRequestSeq) return;
    rows.value = result.items;
    counts.value = result.viewCounts;
    publicCashCustodySetupRequired.value = Boolean(result.publicCashCustodySetupRequired);
  } catch (error) {
    if (reqSeq !== fundsWorkbenchRequestSeq) return;
    loadError.value = formatUnknownApiError(error, "统一资金工作台读取失败");
  } finally {
    if (reqSeq === fundsWorkbenchRequestSeq) {
      loading.value = false;
    }
  }
}

watch(tablePrefs.storageKey, () => {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_FUNDS_SORT };
});

watch([view, source], () => {
  page.value = 1;
  clearBatchSelection();
  void loadWorkbench();
});
watch(
  selectedProjectId,
  async (nextProjectId) => {
    const seq = ++projectProfileLoadSeq;
    if (!nextProjectId) {
      selectedProjectSelfOperated.value = false;
      return;
    }
    try {
      const profile = await fetchProjectOperatingProfile(nextProjectId);
      if (seq !== projectProfileLoadSeq) return;
      selectedProjectSelfOperated.value =
        resolveProjectContractingMode(profile) === "self_operated";
    } catch {
      if (seq !== projectProfileLoadSeq) return;
      selectedProjectSelfOperated.value = false;
    }
  },
  { immediate: true }
);

watch([selectedProjectId, keyword, priorityFilter], () => {
  page.value = 1;
});
watch(
  () => filteredRows.value.length,
  (total) => {
    const maxPage = Math.max(1, Math.ceil(total / pageSize.value));
    if (page.value > maxPage) {
      page.value = maxPage;
    }
  }
);
onMounted(() => {
  void Promise.all([
    loadWorkbench(),
    fetchProjects()
      .then((items) => {
        projects.value = items;
      })
      .catch(() => {
        projects.value = [];
      })
  ]);
});
</script>

<template>
  <JgWorkbenchShell
    class="funds-workbench"
    title="资金办理工作台"
    skeleton="ledger"
  >
    <template #actions>
      <t-button
        v-if="canOpenCompanyTransferLedger"
        variant="outline"
        size="medium"
        @click="router.push('/公司互转台账')"
      >
        公司互转台账
      </t-button>
      <JgBusinessRecordLink
        v-if="canRegisterConstructionPayment && !selectedProjectSelfOperated"
        :to="{
          path: '/项目经营',
          query: {
            ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
            registerConstructionPayment: '1'
          }
        }"
        appearance="button-outline"
        size="medium"
        label="登记施工企业付款"
      />
      <JgBusinessRecordLink
        v-if="canRegisterConstructionPayment && !selectedProjectSelfOperated"
        :to="{
          path: '/项目经营',
          query: {
            ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
            registerConstructionDeduction: '1'
          }
        }"
        appearance="button-outline"
        size="medium"
        label="登记施工企业扣费"
      />
    </template>

    <PublicCashCustodianSetupAlert
      :visible="publicCashCustodySetupRequired"
      action-context="登记公共现金实付"
    />

    <div
      class="jg-scope-cross-bar"
      role="status"
      data-testid="funds-workbench-scope-tip"
    >
      <span class="jg-scope-cross-bar__text">
        本页按全站待付支出申请单集中排队、登记实付、补传凭证与短结作废；查看全站已入账收/付/互转/退款现金流明细 →
      </span>
      <JgBusinessRecordLink
        v-if="canOpenFundFlow"
        :to="fundFlowRouteLocation"
        size="small"
        label="前往资金流水明细账"
        :new-tab="false"
        data-testid="funds-workbench-to-flow-link"
      />
    </div>

    <JgLedgerCard
      v-model:active-tab="view"
      class="funds-ledger"
      :tabs="workbenchTabs"
      title="待付事项清单"
      :count-text="ledgerCountText"
      table-width-mode="auto"
      aria-label="资金办理工作台台账"
    >
      <template #toolbar>
        <JgFilterBar
          v-model:keyword="keyword"
          filter-mode="client-all"
          embedded
          keyword-placeholder="搜索编号 / 付款方 / 收款方 / 事由 / 采购人 / 经办人 / 项目"
          keyword-aria-label="搜索资金办理单号、付款方、收款方、事由、采购人、经办人或项目"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-reset="true"
          :loading="loading"
          @reset="resetFilters"
          @remove-chip="removeFilterChip"
        >
          <template #primary>
            <div class="funds-workbench__filter-field">
              <t-select
                v-model="selectedProjectId"
                :options="projectOptions"
                size="medium"
                filterable
                clearable
                placeholder="全部项目"
                aria-label="按项目筛选"
                :disabled="loading"
              />
            </div>
            <div class="funds-workbench__filter-field">
              <t-select
                v-model="source"
                :options="sourceOptions"
                size="medium"
                aria-label="按来源筛选"
                :disabled="loading"
              />
            </div>
            <div class="funds-workbench__filter-field">
              <t-select
                v-model="priorityFilter"
                :options="priorityFilterOptions"
                size="medium"
                aria-label="按付款优先级筛选"
                :disabled="loading"
              />
            </div>
          </template>
        </JgFilterBar>
      </template>

      <template
        v-if="(payeeQuickSelectGroups.length > 0 && !loading && !loadError) || selectedCount > 0"
        #banners
      >
        <div
          v-if="payeeQuickSelectGroups.length > 0 && !loading && !loadError"
          class="funds-batch-quick-bar"
          role="region"
          aria-label="按收款人一键全选合并实付"
        >
          <span class="funds-batch-quick-bar__label">按收款人一键全选：</span>
          <t-button
            v-for="group in payeeQuickSelectGroups"
            :key="group.key"
            size="small"
            variant="outline"
            @click="selectAllByPayeeGroup(group.items)"
          >
            {{ group.payeeName }}（{{ group.items.length }} 张待付，共 {{ group.totalYuan }}）
          </t-button>
        </div>

        <BatchSelectionActionBar
          :selected-count="selectedCount"
          :summary-text="batchSelectionSummaryText"
          primary-label="合并登记实付"
          :primary-disabled="selectedCount < MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE"
          :primary-disabled-reason="selectedCount === 1 ? '请至少选择 2 张同一收款人的报销单' : ''"
          @clear="clearBatchSelection"
          @primary="startBatchPayment"
        />
      </template>

      <JgResultState
        :loading="loading"
        :has-results="filteredRows.length > 0"
        :error="loadError"
        empty-title="当前筛选下暂无资金事项"
        empty-description="本页仅做统一待办汇总；请在来源单据完成付款或放款办理。"
        @retry="loadWorkbench"
      >
        <div
          v-if="!isCompact"
          class="jg-desktop-record-list"
        >
          <JgLedgerTable
            row-key="id"
            size="small"
            table-width-mode="auto"
            scroll-mode="viewport"
            :preferences="tablePrefs"
            :data="pagedRows"
            :loading="loading"
            @sort-change="handleSortChange"
            @reset-preferences="handleResetPreferences"
          >
            <template #selection="{ row }">
              <t-tooltip
                :content="rowBatchSelectionDisabledReason(row) || '选择加入合并实付'"
                placement="top"
              >
                <span class="funds-selection-trigger">
                  <t-checkbox
                    :checked="selectedMap.has(row.id)"
                    :disabled="Boolean(rowBatchSelectionDisabledReason(row))"
                    @change="(checked: boolean) => toggleBatchRowSelection(row, checked)"
                  />
                </span>
              </t-tooltip>
            </template>
            <template #matterSummary="{ row }">
              <div class="funds-matter-cell">
                <JgLedgerSummaryCell :text="fundsMatterTitle(row)" />
                <div class="funds-matter-cell__tags">
                  <span>{{ sourceLabel(row.source) }}</span>
                  <template
                    v-for="(tag, idx) in fundsVisibleSummaryTags(row)"
                    :key="`${idx}-${tag}`"
                  >
                    <span
                      class="funds-cell-sep"
                      aria-hidden="true"
                    >·</span>
                    <span :class="{ 'funds-tag--risk': isSummaryRiskTag(tag) }">{{ tag }}</span>
                  </template>
                </div>
                <div class="funds-matter-cell__meta">
                  <span v-if="shouldShowFundsScopeInMeta(row)">{{ fundsScopeDisplayText(row) }}</span>
                  <JgBusinessRecordLink
                    :new-tab="true"
                    :to="sourceLocation(row)"
                    :label="row.code"
                    mono
                    size="small"
                    theme="default"
                  />
                </div>
                <div
                  v-if="row.paymentPlanId"
                  class="funds-plan-meta"
                  data-testid="funds-row-payment-plan-source"
                >
                  <JgBusinessRecordLink
                    :new-tab="true"
                    business-type="project_fund_plan"
                    :record-id="row.paymentPlanId"
                    :label="`来自资金计划：${row.paymentPlanCode || '查看计划'}`"
                    size="small"
                  />
                  <span v-if="row.plannedFundAccountLabel || row.plannedPayerAccountNameSnapshot">
                    原计划拟出款账户（参考）：{{ row.plannedFundAccountLabel || row.plannedPayerAccountNameSnapshot }}（打包报批不等于必须合并打款）
                  </span>
                  <span v-else>打包报批不等于必须合并打款</span>
                </div>
              </div>
            </template>
            <template #parties="{ row }">
              <JgPartyPair
                :payer-name="resolveFundsWorkbenchPayerDisplay(row)"
                :payee-name="resolveFundsWorkbenchPayeeDisplay(row)"
                :payer-label="fundsPartyLabels(row).payerLabel"
                :payee-label="fundsPartyLabels(row).payeeLabel"
                layout="stack"
              />
            </template>
            <template #progress="{ row }">
              <div class="funds-progress-cell">
                <JgAmount
                  :cents="row.requestedAmountCents"
                  hide-symbol
                  empty-text="待核对"
                />
                <span class="funds-cell-sub">
                  已付
                  <JgAmount
                    :cents="row.paidAmountCents"
                    hide-symbol
                    empty-text="待核对"
                  />
                </span>
                <span class="funds-cell-sub">
                  待办
                  <JgAmount
                    :cents="row.remainingAmountCents"
                    hide-symbol
                    empty-text="待核对"
                  />
                </span>
              </div>
            </template>
            <template #handlerAndTime="{ row }">
              <div class="funds-stack-cell">
                <span class="funds-cell-primary">{{ fundsPeopleSummary(row).peoplePrimaryText }}</span>
                <span
                  v-if="fundsPeopleSummary(row).peopleSubText"
                  class="funds-cell-sub"
                >{{ fundsPeopleSummary(row).peopleSubText }}</span>
                <span class="funds-cell-sub funds-tabular">{{ submittedAtText(row) }}</span>
              </div>
            </template>
            <template #status="{ row }">
              <div class="funds-stack-cell">
                <JgStatusTag
                  variant="dot"
                  :label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
                  :tone="statusTone(row)"
                />
                <JgPaymentPriorityControl
                  v-if="row.paymentPriorityBusinessType"
                  :business-type="row.paymentPriorityBusinessType"
                  :business-id="row.id"
                  :priority="row.paymentPriority"
                  :note="row.paymentPriorityNote"
                  :updated-by-name="row.paymentPriorityUpdatedByName"
                  :updated-at="row.paymentPriorityUpdatedAt"
                  :can-edit="Boolean(row.canSetPaymentPriority)"
                  show-inline-note
                  @updated="handleFundsPriorityUpdated"
                />
                <JgPendingHandlerCell
                  v-if="hasFundsPendingHandler(row)"
                  :names="row.currentHandlerNames"
                  :mode="row.currentHandlerMode"
                  :subtitle="row.currentHandlerSubtitle"
                  :my-approval-turn-state="row.myApprovalTurnState"
                  :nodes-ahead-count="row.nodesAheadCount"
                  :my-upcoming-node-name="row.myUpcomingNodeName"
                />
              </div>
            </template>
            <template #code="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="sourceLocation(row)"
                :label="row.code"
                mono
              />
            </template>
            <template #source="{ row }">
              {{ sourceLabel(row.source) }}
            </template>
            <template #project="{ row }">
              <div class="funds-stack-cell">
                <span v-if="row.project">{{ row.project.code }} · {{ row.project.name }}</span>
                <span class="funds-cell-sub">{{ row.sourceDocument }}</span>
              </div>
            </template>
            <template #reason="{ row }">
              <JgLedgerSummaryCell :text="row.reason || '—'" />
            </template>
            <template #payeeName="{ row }">
              {{ resolveFundsWorkbenchPayeeDisplay(row) }}
            </template>
            <template #payerName="{ row }">
              {{ resolveFundsWorkbenchPayerDisplay(row) }}
            </template>
            <template #handlerName="{ row }">
              <div class="funds-stack-cell">
                <span>{{ handlerText(row) }}</span>
                <span
                  v-if="applicantNoteText(row)"
                  class="funds-cell-sub"
                >{{ applicantNoteText(row) }}</span>
              </div>
            </template>
            <template #purchaserName="{ row }">
              {{ row.purchaserName || "—" }}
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
            <template #createdAt="{ row }">
              <span class="jg-mono-code">{{ submittedAtText(row) }}</span>
            </template>
            <template #updatedAt="{ row }">
              <span class="jg-mono-code">{{ dateTime(row.updatedAt) }}</span>
            </template>
            <template #actions="{ row }">
              <div class="funds-row-actions">
                <JgBusinessRecordLink
                  v-if="rowCanRecordPayment(row)"
                  :to="sourceLocation(row, true)"
                  :label="rowPaymentActionLabel(row)"
                  :new-tab="true"
                />
                <JgBusinessRecordLink
                  :new-tab="true"
                  :to="sourceLocation(row)"
                  :label="rowCanRecordPayment(row) ? '查看原单' : '查看详情'"
                />
              </div>
            </template>
          </JgLedgerTable>
        </div>
        <div
          v-else
          class="funds-mobile-list"
          aria-label="资金办理移动端卡片列表"
        >
          <JgMobileRecordCard
            v-for="row in pagedRows"
            :key="row.id"
            :title="fundsMatterTitle(row)"
            :code="row.code"
            :subtitle="mobileFundsSubtitle(row)"
            :status-label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
            :status-tone="statusTone(row)"
            status-variant="dot"
            :facts="mobileFundsFacts(row)"
            :aria-label="row.code"
          >
            <template
              v-if="row.paymentPriorityBusinessType"
              #tags
            >
              <JgPaymentPriorityControl
                :business-type="row.paymentPriorityBusinessType"
                :business-id="row.id"
                :priority="row.paymentPriority"
                :note="row.paymentPriorityNote"
                :updated-by-name="row.paymentPriorityUpdatedByName"
                :updated-at="row.paymentPriorityUpdatedAt"
                :can-edit="Boolean(row.canSetPaymentPriority)"
                @updated="handleFundsPriorityUpdated"
              />
            </template>
            <template #selection>
              <t-tooltip
                :content="rowBatchSelectionDisabledReason(row) || '选择加入合并实付'"
                placement="top"
              >
                <span class="funds-selection-trigger funds-selection-trigger--mobile">
                  <t-checkbox
                    :checked="selectedMap.has(row.id)"
                    :disabled="Boolean(rowBatchSelectionDisabledReason(row))"
                    @change="(checked: boolean) => toggleBatchRowSelection(row, checked)"
                  />
                </span>
              </t-tooltip>
            </template>
            <template #amount>
              <div class="funds-mobile-amounts">
                <div class="funds-stack-cell">
                  <span class="funds-cell-sub">应付总额</span>
                  <JgAmount
                    :cents="row.requestedAmountCents"
                    size="summary"
                    align="left"
                    empty-text="待核对"
                  />
                </div>
                <div class="funds-mobile-amounts__pair">
                  <span class="funds-cell-sub">已付 <JgAmount :cents="row.paidAmountCents" align="left" empty-text="待核对" /></span>
                  <span class="funds-cell-sub">待办 <JgAmount :cents="row.remainingAmountCents" align="left" empty-text="待核对" /></span>
                </div>
              </div>
            </template>
            <template
              v-if="row.paymentPriorityNote || hasFundsPendingHandler(row) || row.paymentPlanId || row.plannedFundAccountLabel || row.plannedPayerAccountNameSnapshot"
              #extra
            >
              <div
                v-if="row.paymentPriorityNote"
                class="funds-plan-meta"
              >
                <span class="funds-cell-sub">优先级说明：{{ row.paymentPriorityNote }}</span>
              </div>
              <div
                v-if="hasFundsPendingHandler(row)"
                class="funds-plan-meta"
              >
                <span class="funds-cell-sub">当前待办人</span>
                <JgPendingHandlerCell
                  :names="row.currentHandlerNames"
                  :mode="row.currentHandlerMode"
                  :subtitle="row.currentHandlerSubtitle"
                  :my-approval-turn-state="row.myApprovalTurnState"
                  :nodes-ahead-count="row.nodesAheadCount"
                  :my-upcoming-node-name="row.myUpcomingNodeName"
                />
              </div>
              <div
                v-if="row.paymentPlanId || row.plannedFundAccountLabel || row.plannedPayerAccountNameSnapshot"
                class="funds-plan-meta"
              >
                <JgBusinessRecordLink
                  v-if="row.paymentPlanId"
                  :new-tab="false"
                  business-type="project_fund_plan"
                  :record-id="row.paymentPlanId"
                  :label="`来自资金计划：${row.paymentPlanCode || '查看计划'}`"
                />
                <span v-if="row.plannedFundAccountLabel || row.plannedPayerAccountNameSnapshot">
                  原计划拟出款账户（参考）：{{ row.plannedFundAccountLabel || row.plannedPayerAccountNameSnapshot }}
                </span>
              </div>
            </template>
            <template #actions>
              <JgBusinessRecordLink
                :to="sourceLocation(row, rowCanRecordPayment(row))"
                :new-tab="false"
                appearance="mobile-primary"
                size="small"
                :label="rowCanRecordPayment(row) ? rowPaymentActionLabel(row) : '查看原单'"
              />
              <JgBusinessRecordLink
                v-if="rowCanRecordPayment(row)"
                :to="sourceLocation(row)"
                :new-tab="false"
                appearance="button-outline"
                size="small"
                label="查看原单"
              />
            </template>
          </JgMobileRecordCard>
        </div>
      </JgResultState>

      <template
        v-if="filteredRows.length > 0"
        #footer
      >
        <t-pagination
          :current="page"
          :page-size="pageSize"
          :total="filteredRows.length"
          :total-content="false"
          :page-size-options="[20, 50, 100]"
          size="small"
          show-jumper
          @change="handlePageChange"
        />
      </template>
    </JgLedgerCard>
  </JgWorkbenchShell>
</template>

<style scoped>
.funds-workbench__filter-field { flex: 0 1 200px; min-width: 160px; max-width: 240px; }
.funds-batch-quick-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs) var(--jg-space-sm); } .funds-batch-quick-bar__label { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-medium); }
.funds-matter-cell, .funds-stack-cell, .funds-plan-meta, .funds-mobile-amounts, .funds-mobile-amounts__pair { display: grid; gap: var(--jg-space-xs); min-width: 0; }
.funds-matter-cell__tags, .funds-matter-cell__meta { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: var(--jg-space-xs); row-gap: var(--jg-space-xs); font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-compact); }
.funds-matter-cell__tags { color: var(--jg-color-text-secondary); } .funds-matter-cell__meta { column-gap: var(--jg-space-sm); color: var(--jg-color-text-tertiary); }
.funds-cell-sep, .funds-cell-sub, .funds-plan-meta { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-compact); }
.funds-cell-primary { color: var(--jg-color-text-primary); font-weight: var(--jg-font-weight-medium); line-height: var(--jg-line-height-compact); }
.funds-tag--risk { color: var(--jg-status-warning-ink); font-weight: var(--jg-font-weight-medium); } .funds-tabular { white-space: nowrap; font-variant-numeric: tabular-nums; }
.funds-progress-cell { display: grid; justify-items: end; gap: var(--jg-space-xs); font-variant-numeric: tabular-nums; } .funds-progress-cell .funds-cell-sub { display: inline-flex; align-items: baseline; gap: var(--jg-space-xs); white-space: nowrap; }
.funds-row-actions { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs); } .funds-selection-trigger { display: inline-flex; align-items: center; justify-content: center; }
.funds-mobile-list { display: grid; gap: var(--jg-space-sm); padding: var(--jg-space-sm); }
@media (max-width: 767px) {
  .funds-workbench__filter-field { flex: 1 1 100%; max-width: 100%; }
  .funds-ledger :deep(.jg-ledger-card__tabs) { padding-inline: var(--jg-space-sm); } .funds-ledger :deep(.jg-ledger-card-v3__header-main) { flex: 1 1 100%; width: 100%; }
  .funds-ledger :deep(.t-tabs__operations) { display: none; } .funds-ledger :deep(.t-tabs__nav-scroll) { overflow-x: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; padding-inline-end: var(--jg-space-lg); }
  .funds-ledger :deep(.t-tabs__nav-wrap) { display: flex; flex-wrap: nowrap; width: max-content; }
  .funds-ledger :deep(.t-tabs__nav-item) { flex: 0 0 auto; white-space: nowrap; } .funds-ledger :deep(.t-tabs__nav-item-text-wrapper) { overflow: visible; text-overflow: clip; white-space: nowrap; }
  .funds-selection-trigger--mobile, .funds-selection-trigger--mobile :deep(.t-checkbox) { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; }
}
</style>
