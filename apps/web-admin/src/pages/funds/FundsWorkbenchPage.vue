<script setup lang="ts">
import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import BatchSelectionActionBar from "../../components/BatchSelectionActionBar.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { TableSort } from "tdesign-vue-next";
import {
  MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE,
  MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE,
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
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import PublicCashCustodianSetupAlert from "../../components/PublicCashCustodianSetupAlert.vue";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  sanitizeLedgerDisplayText
} from "../../lib/ledger-plain-text";
import { centsTextToYuanText } from "../../lib/money";
import {
  resolveFundsWorkbenchPayeeDisplay,
  resolveFundsWorkbenchPayerDisplay
} from "../../lib/expense-payee-display";
import { formatBeijingDateTime } from "../../lib/date-display";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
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
    ["comprehensive_director", "finance_accountant", "finance_director"].includes(role)
  )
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
const selectedProjectId = ref(typeof route.query.project === "string" ? route.query.project : "");
const selectedProjectSelfOperated = ref(false);
let projectProfileLoadSeq = 0;
const keyword = ref("");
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
  { label: "零星费用实际付款", value: "incidental_expense" },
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

const FUNDS_WORKBENCH_COLUMNS: JgLedgerColumnDefinition<FundsWorkbenchItem>[] = [
  { key: "selection", label: "选单", required: true, fixed: "left", defaultWidth: 48, align: "center", resizable: false },
  { key: "code", label: "业务编号", required: true, defaultWidth: 148, cellRole: "code" },
  { key: "source", label: "来源", defaultWidth: 96, cellRole: "short" },
  { key: "project", label: "项目 / 来源单据", defaultWidth: 148, cellRole: "full-name" },
  { key: "progress", label: "金额进度", defaultWidth: 176, cellRole: "money", align: "right", sortable: true },
  { key: "reason", label: "付款事由", defaultWidth: 132, cellRole: "summary" },
  { key: "payeeName", label: "收款对象", defaultWidth: 128, cellRole: "full-name" },
  { key: "status", label: "状态", defaultWidth: 104, cellRole: "short" },
  { key: "payerName", label: "我方付款主体", defaultVisible: false, defaultWidth: 148, cellRole: "full-name" },
  { key: "handlerName", label: "经办人", defaultVisible: false, defaultWidth: 108, cellRole: "short" },
  { key: "currentHandler", label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, defaultVisible: false, defaultWidth: 136, cellRole: "short" },
  { key: "createdAt", label: "提交时间", defaultVisible: false, defaultWidth: 148, cellRole: "time", sortable: true },
  { key: "updatedAt", label: "更新时间", defaultVisible: false, defaultWidth: 148, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 136, cellRole: "actions", resizable: false }
];

const tablePrefs = useTablePreferences<FundsWorkbenchItem>({
  pageId: "funds-workbench",
  schemaVersion: 4,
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

function submittedAtText(row: FundsWorkbenchItem): string {
  return dateTime(row.createdAt || row.updatedAt);
}

const filteredRows = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  const matched = rows.value.filter((row) => {
    if (selectedProjectId.value && row.project?.id !== selectedProjectId.value) {
      return false;
    }
    if (!kw) return true;
    const haystack = [
      row.code,
      row.reason,
      row.sourceDocument,
      row.payeeName ?? "",
      row.effectivePayeeName ?? "",
      row.payerName ?? "",
      row.handlerName ?? "",
      row.applicantName ?? "",
      row.project?.code ?? "",
      row.project?.name ?? "",
      row.statusLabel,
      sourceLabel(row.source)
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(kw);
  });

  const activeSort = tablePrefs.sort.value ?? DEFAULT_FUNDS_SORT;
  const factor = activeSort.direction === "asc" ? 1 : -1;
  return [...matched].sort((left, right) => {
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
    Boolean(keyword.value.trim())
);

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
  page.value = 1;
}

function removeFilterChip(key: string) {
  if (key === "project") selectedProjectId.value = "";
  if (key === "source") source.value = "all";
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
        totalYuan: centsTextToYuanText(totalCents.toString())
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
  return `${payeeName} · 合并实付总额 ¥${centsTextToYuanText(totalCents.toString())}`;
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
  return ({ contract_payment: "合同付款", spot_procurement_payment: "零星材料付款", expense_reimbursement: "费用报销补付", incidental_expense: "零星费用实际付款", loan_disbursement: "借款放款" } as Record<string, string>)[value];
}
function statusTone(row: FundsWorkbenchItem) {
  if (row.statusLabel === "已完成") return "success" as const;
  if (row.pendingEvidence || row.statusLabel === "审批中" || row.statusLabel === "已批待付" || row.statusLabel === "部分支付" || row.statusLabel === "待退款处理" || row.statusLabel === "待补凭证") return "warning" as const;
  return "default" as const;
}
function amount(value: string | null) {
  return value === null ? "待核对" : `¥${centsTextToYuanText(value)}`;
}
function projectText(row: FundsWorkbenchItem) { return row.project ? `${row.project.code} · ${row.project.name} · ${row.sourceDocument}` : row.sourceDocument; }
const mobileRows = computed(() => pagedRows.value.map((row) => ({
  id: row.id,
  title: `${row.code} · ${sourceLabel(row.source)}`,
  meta: projectText(row),
  status: row.statusLabel,
  tone: statusTone(row),
  facts: [
    { label: "付款事由", value: row.reason || "—" },
    { label: "付款主体", value: resolveFundsWorkbenchPayerDisplay(row) },
    { label: "收款对象", value: resolveFundsWorkbenchPayeeDisplay(row) },
    {
      label: "经办人",
      value: applicantNoteText(row) ? `${handlerText(row)}（${applicantNoteText(row)}）` : handlerText(row)
    },
    { label: "应付", value: amount(row.requestedAmountCents) },
    { label: "已付", value: amount(row.paidAmountCents) },
    { label: "待办金额", value: amount(row.remainingAmountCents) },
    ...(row.paymentPlanId
      ? [
          {
            label: "来源资金计划",
            value: row.paymentPlanCode
              ? `${row.paymentPlanCode}（打包报批，独立打款）`
              : "项目资金计划（打包报批，独立打款）"
          }
        ]
      : []),
    ...(row.plannedFundAccountLabel || row.plannedPayerAccountNameSnapshot
      ? [
          {
            label: "原计划拟出款账户（参考）",
            value: row.plannedFundAccountLabel || row.plannedPayerAccountNameSnapshot || "—"
          }
        ]
      : []),
    { label: "提交时间", value: submittedAtText(row) }
  ],
  nextAction: rowCanRecordPayment(row) ? rowPaymentActionLabel(row) : "查看原单",
  to: sourceLocation(row, rowCanRecordPayment(row))
})));
function findPagedRow(id: string): FundsWorkbenchItem | undefined {
  return pagedRows.value.find((row) => row.id === id);
}
function openMobileSource(id: string) {
  const row = rows.value.find((item) => item.id === id);
  if (row) openSource(row, rowCanRecordPayment(row));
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
function openSource(row: FundsWorkbenchItem, autoOpenPayment = false) {
  openRouteInNewTab(router, sourceLocation(row, autoOpenPayment));
}
async function loadWorkbench() {
  loading.value = true;
  loadError.value = "";
  try {
    const result = await fetchFundsWorkbench({
      view: view.value,
      source: source.value,
      sort: resolveFundsSortParam(tablePrefs.sort.value)
    });
    rows.value = result.items;
    counts.value = result.viewCounts;
    publicCashCustodySetupRequired.value = Boolean(result.publicCashCustodySetupRequired);
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "统一资金工作台读取失败");
  } finally {
    loading.value = false;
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

watch([selectedProjectId, keyword], () => {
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
    title="全部付款总览"
    skeleton="ledger"
  >
    <template #actions>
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

    <JgLedgerCard
      v-model:active-tab="view"
      class="funds-ledger"
      :tabs="workbenchTabs"
      title="全部付款总览"
      :count-text="ledgerCountText"
      table-width-mode="standard"
      aria-label="全部付款总览台账"
    >
      <template #toolbar>
        <JgFilterBar
          v-model:keyword="keyword"
          filter-mode="client-all"
          embedded
          keyword-placeholder="搜索编号 / 收款人 / 事由 / 项目"
          keyword-aria-label="搜索资金办理单号、收款人、事由或项目"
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
            {{ group.payeeName }}（{{ group.items.length }} 张待付，共 ¥{{ group.totalYuan }}）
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
        empty-description="本页不产生付款或放款事实；请在来源单据完成受控业务操作。"
        @retry="loadWorkbench"
      >
        <div
          v-if="!isCompact"
          class="jg-desktop-record-list"
        >
          <JgLedgerTable
            row-key="id"
            size="small"
            table-width-mode="standard"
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
              <div class="funds-project-cell">
                <span v-if="row.project">{{ row.project.code }} · {{ row.project.name }}</span>
                <span class="funds-project-cell__source">{{ row.sourceDocument }}</span>
                <div
                  v-if="row.paymentPlanId"
                  class="funds-project-cell__plan"
                  data-testid="funds-row-payment-plan-source"
                >
                  <t-tag
                    size="small"
                    theme="primary"
                    variant="light"
                  >
                    <JgBusinessRecordLink
                      :new-tab="true"
                      business-type="project_fund_plan"
                      :record-id="row.paymentPlanId"
                      :label="`来自资金计划：${row.paymentPlanCode || '查看计划'}`"
                    />
                  </t-tag>
                  <span
                    v-if="row.plannedFundAccountLabel || row.plannedPayerAccountNameSnapshot"
                    class="funds-project-cell__plan-ref"
                  >
                    原计划拟出款账户（参考）：{{ row.plannedFundAccountLabel || row.plannedPayerAccountNameSnapshot }}（打包报批不等于合并打款）
                  </span>
                  <span
                    v-else
                    class="funds-project-cell__plan-ref"
                  >
                    打包报批不等于必须合并打款
                  </span>
                </div>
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
              <div class="funds-handler-cell">
                <span>{{ handlerText(row) }}</span>
                <span
                  v-if="applicantNoteText(row)"
                  class="funds-handler-cell__sub"
                >{{ applicantNoteText(row) }}</span>
              </div>
            </template>
            <template #progress="{ row }">
              <div class="funds-progress-cell">
                <strong class="jg-money">{{ amount(row.requestedAmountCents) }}</strong>
                <span class="jg-money">已付 {{ amount(row.paidAmountCents) }} · 待办 {{ amount(row.remainingAmountCents) }}</span>
              </div>
            </template>
            <template #status="{ row }">
              <JgStatusTag
                :label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
                :tone="statusTone(row)"
              />
            </template>
            <template #currentHandler="{ row }">
              <JgPendingHandlerCell
                :names="row.currentHandlerNames"
                :mode="row.currentHandlerMode"
                :subtitle="row.currentHandlerSubtitle"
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
          class="funds-mobile-wrap"
        >
          <BusinessMobileCards
            :items="mobileRows"
            :loading="loading"
            @open="openMobileSource"
          >
            <template #selection="{ item }">
              <t-tooltip
                v-if="findPagedRow(item.id)"
                :content="rowBatchSelectionDisabledReason(findPagedRow(item.id)!) || '选择加入合并实付'"
                placement="top"
              >
                <span class="funds-selection-trigger">
                  <t-checkbox
                    :checked="selectedMap.has(item.id)"
                    :disabled="Boolean(rowBatchSelectionDisabledReason(findPagedRow(item.id)!))"
                    @change="(checked: boolean) => toggleBatchRowSelection(findPagedRow(item.id)!, checked)"
                  />
                </span>
              </t-tooltip>
            </template>
            <template #actions="{ item }">
              <JgBusinessRecordLink
                v-if="findPagedRow(item.id) && rowCanRecordPayment(findPagedRow(item.id)!)"
                :to="sourceLocation(findPagedRow(item.id)!)"
                appearance="button-outline"
                size="small"
                label="查看原单"
                :new-tab="true"
              />
            </template>
          </BusinessMobileCards>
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
.funds-workbench__filter-field {
  flex: 0 1 200px;
  min-width: 160px;
  max-width: 240px;
}

.funds-batch-quick-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.funds-batch-quick-bar__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.funds-ledger :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.funds-ledger :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}

.funds-project-cell,
.funds-handler-cell {
  display: grid;
  gap: var(--jg-space-xs);
}

.funds-project-cell__source,
.funds-handler-cell__sub {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.funds-project-cell__plan {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.funds-project-cell__plan-ref {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.funds-progress-cell {
  display: grid;
  justify-items: end;
  gap: 2px;
  font-variant-numeric: tabular-nums;
}

.funds-progress-cell strong {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}

.funds-progress-cell span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  white-space: normal;
  text-align: right;
}

.funds-row-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  white-space: nowrap;
}

.funds-selection-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.funds-mobile-wrap {
  display: none;
}

@media (max-width: 767px) {
  .funds-workbench__filter-field {
    flex: 1 1 100%;
    max-width: 100%;
  }

  .funds-mobile-wrap {
    display: block;
    padding: var(--jg-space-sm);
  }
}
</style>
