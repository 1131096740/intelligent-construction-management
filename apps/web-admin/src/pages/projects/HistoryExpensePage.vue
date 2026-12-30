<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import type { TableSort } from "tdesign-vue-next";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import { toastSuccess, toastWarning } from "../../lib/feedback-toast";
import { formatBeijingDateTime } from "../../lib/date-display";
import { fetchProjects, type ProjectOptionReadModel } from "../../api/core-flow-read.api";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { fetchCompanyEntityManagement, type CompanyEntityModel } from "../../api/company-entity.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  abandonHistoryExpenseBatch,
  activateHistoryExpenseBatch,
  confirmHistoryExpenseBatch,
  correctHistoryExpenseRow,
  createHistoryExpenseBatch,
  downloadHistoryExpenseTemplate,
  fetchCompanyHistoryExpenseLedger,
  fetchHistoryExpenseBatch,
  fetchHistoryExpenseBatches,
  fetchHistoryExpenseCapability,
  precheckHistoryExpenseExcel,
  precheckHistoryExpenses,
  resubmitHistoryExpenseBatch,
  updateHistoryExpenseDraftRow,
  verifyHistoryExpenseRow,
  withdrawHistoryExpenseBatch,
  type HistoryExpenseScope,
  type CompanyHistoryExpenseLedger,
  type HistoryExpenseBatchListItem,
  type HistoryExpenseBatchReadModel,
  type HistoryExpenseCapability,
  type HistoryExpensePaymentStatus,
  type HistoryExpensePrecheckResult,
  type HistoryExpenseReviewOutcome,
  type HistoryExpenseRowInput,
  type HistoryExpenseRowReadModel
} from "../../api/history-expense.api";
import { centsTextToYuanText, formatCentsDisplay } from "../../lib/money";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import { resolveBusinessRecordRoute } from "../../lib/business-record-route";
import {
  clearRouteQueryKeys,
  readSingleRouteQuery
} from "../../lib/new-tab-navigation";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../components/ApprovalWithdrawDialog.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import BusinessMobileCards, { type BusinessMobileCard } from "../../components/BusinessMobileCards.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFileUploader, { type JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";
import { usePersonnelMobile } from "../organization/use-personnel-mobile";
import {
  parseSortableBigInt,
  parseSortableTimestamp,
  resolveHistoryExpenseRowTarget,
  resolveNextProjectTableSort
} from "./project-ledger-table.helpers";

const route = useRoute();
const router = useRouter();
const routeRecordId = computed(() => readSingleRouteQuery(route.query, "recordId"));
const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const canSeeCompanyHistory = computed(() => auth?.user?.globalRoleKeys.some(role =>
  role === "comprehensive_director" || role === "finance_accountant" || role === "finance_director") ?? false);
const projects = ref<ProjectOptionReadModel[]>([]);
const companies = ref<CompanyEntityModel[]>([]);
const scopeKind = ref<"project" | "company">("project");
type HistoryTab = "batches" | "import" | "detail";
const historyTab = ref<HistoryTab>("batches");
const selectedCompanyId = ref(readSingleRouteQuery(route.query, "companyEntityId"));
const companyLedger = ref<CompanyHistoryExpenseLedger | null>(null);
const selectedProjectId = ref(readSingleRouteQuery(route.query, "projectId"));
const selectedScope = computed(() => scopeKind.value === "project"
  ? selectedProjectId.value
  : selectedCompanyId.value ? { companyEntityId: selectedCompanyId.value } : "");
const companyOptions = computed(() => companies.value.map(company => ({
  value: company.id, label: company.isActive ? company.name : `${company.name}（已停用）`
})));
const capability = ref<HistoryExpenseCapability | null>(null);
const batches = ref<HistoryExpenseBatchListItem[]>([]);
const mobile = usePersonnelMobile();
const mobileBatches = computed<BusinessMobileCard[]>(() => batches.value.map(row => ({
  id: row.id,
  title: row.batchNo,
  status: row.statusLabel,
  tone: statusTone(row.status),
  facts: [
    { label: "总行数", value: String(row.totalRows) },
    { label: "已入账", value: String(row.activatedRows) },
    { label: "待核对", value: String(row.pendingRows) },
    { label: "创建时间", value: formatCreatedAt(row.createdAt) }
  ],
  nextAction: "查看批次",
  to: resolveBusinessRecordRoute(
    "history_expense",
    row.id,
    scopeKind.value === "company"
      ? { companyEntityId: selectedCompanyId.value }
      : { projectId: selectedProjectId.value }
  )
})));
const detail = ref<HistoryExpenseBatchReadModel | null>(null);
const precheck = ref<HistoryExpensePrecheckResult | null>(null);
const pasteText = ref("");
const excelFiles = ref<JgUploaderFileItem[]>([]);
const excelPreview = ref<Awaited<ReturnType<typeof precheckHistoryExpenseExcel>> | null>(null);
const excelError = ref("");
const downloadingTemplate = ref(false);
const loading = ref(false);
const actionLoading = ref(false);
const message = ref("");

const verifyDialog = ref(false);
const verifyTarget = ref<HistoryExpenseRowReadModel | null>(null);
const verifyOutcome = ref<HistoryExpenseReviewOutcome>("verified");
const verifyNote = ref("");
const verifySource = ref("");

const correctionDialog = ref(false);
const correctionTarget = ref<HistoryExpenseRowReadModel | null>(null);
const correctionReason = ref("");
const correctionAmount = ref("");
const correctionPaymentStatus = ref<HistoryExpensePaymentStatus>("paid");
const correctionPaidAmount = ref("");
const correctionPayer = ref("");
const correctionCompany = ref("");
const correctionPayee = ref("");
const correctionSource = ref("");

const projectOptions = computed(() =>
  projects.value.map((project) => ({
    value: project.id,
    label: `${project.code ?? ""} ${project.name}`.trim()
  }))
);

const outcomeOptions = [
  { value: "verified", label: "已核实，可入账" },
  { value: "pending", label: "待核对，稍后处理" },
  { value: "not_occurred", label: "未发生（金额为0）" }
];

const paymentLabels: Record<string, string> = {
  paid: "已付款",
  unpaid: "未付款",
  partially_paid: "部分付款",
  unknown: "付款状态待核对"
};

const paymentAliases: Record<string, string> = {
  已付款: "paid",
  已付: "paid",
  未付款: "unpaid",
  未付: "unpaid",
  部分付款: "partially_paid",
  部分已付: "partially_paid",
  未知: "unknown",
  待核对: "unknown",
  "": "unknown"
};

const categoryAliases: Record<string, string> = {
  材料成本: "material",
  材料: "material",
  班组及人工成本: "crew_and_labor",
  人工: "crew_and_labor",
  专业分包成本: "professional_subcontract",
  专业分包: "professional_subcontract",
  机械设备及租赁成本: "machinery_and_rental",
  机械租赁: "machinery_and_rental",
  现场施工及措施费用: "site_construction_and_measures",
  现场费用: "site_construction_and_measures",
  项目日常费用: "project_daily_expense",
  日常费用: "project_daily_expense",
  公司日常费用: "project_daily_expense",
  其他公司费用: "other_project_cost",
  施工企业扣费: "construction_enterprise_deduction",
  其他项目成本: "other_project_cost",
  其他: "other_project_cost"
};

type HistoryExpensePrecheckRow = HistoryExpensePrecheckResult["rows"][number];

const DEFAULT_HISTORY_BATCH_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};
const DEFAULT_HISTORY_ROW_SORT: PersonalTableSort = {
  key: "rowNo",
  direction: "asc"
};

const precheckColumns: readonly JgLedgerColumnDefinition<HistoryExpensePrecheckRow>[] = [
  { key: "rowNo", label: "行号", required: true, fixed: "left", defaultWidth: 76, minWidth: 68, cellRole: "short", sortable: true },
  { key: "businessRef", label: "业务编号", required: true, defaultWidth: 156, minWidth: 132, cellRole: "code" },
  { key: "occurredAt", label: "发生日期", defaultWidth: 120, minWidth: 108, cellRole: "time", sortable: true },
  { key: "purpose", label: "用途", defaultWidth: 210, minWidth: 160, cellRole: "summary" },
  { key: "payeeName", label: "收款方", defaultWidth: 168, minWidth: 132, cellRole: "full-name" },
  { key: "category", label: "类别", defaultWidth: 144, minWidth: 120, cellRole: "short" },
  { key: "amount", label: "金额", defaultWidth: 128, minWidth: 112, align: "right", cellRole: "money", sortable: true },
  { key: "payment", label: "付款情况", defaultWidth: 132, minWidth: 112, cellRole: "short" },
  { key: "paid", label: "已付", defaultWidth: 120, minWidth: 104, align: "right", cellRole: "money", sortable: true },
  { key: "company", label: "承担/付款公司", defaultWidth: 184, minWidth: 148, cellRole: "full-name" },
  { key: "review", label: "核实状态", defaultWidth: 116, minWidth: 96, cellRole: "short" },
  { key: "issues", label: "问题", defaultWidth: 196, minWidth: 150, cellRole: "full-name" },
  { key: "actions", label: "办理", required: true, fixed: "right", defaultWidth: 112, minWidth: 96, cellRole: "actions", resizable: false }
];

const detailColumns: readonly JgLedgerColumnDefinition<HistoryExpenseRowReadModel>[] = [
  { key: "rowNo", label: "行号", required: true, fixed: "left", defaultWidth: 76, minWidth: 68, cellRole: "short", sortable: true },
  { key: "businessRef", label: "业务编号", required: true, defaultWidth: 160, minWidth: 132, cellRole: "code" },
  { key: "occurredAt", label: "发生日期", defaultWidth: 120, minWidth: 108, cellRole: "time", sortable: true },
  { key: "purpose", label: "用途", defaultWidth: 210, minWidth: 160, cellRole: "summary" },
  { key: "payeeName", label: "收款方", defaultWidth: 168, minWidth: 132, cellRole: "full-name" },
  { key: "category", label: "类别", defaultWidth: 144, minWidth: 120, cellRole: "short" },
  { key: "amount", label: "金额", defaultWidth: 128, minWidth: 112, align: "right", cellRole: "money", sortable: true },
  { key: "payment", label: "付款情况", defaultWidth: 132, minWidth: 112, cellRole: "short" },
  { key: "paid", label: "已付", defaultWidth: 120, minWidth: 104, align: "right", cellRole: "money", sortable: true },
  { key: "company", label: "承担/付款公司", defaultWidth: 184, minWidth: 148, cellRole: "full-name" },
  { key: "review", label: "核实状态", defaultWidth: 132, minWidth: 108, cellRole: "short" },
  { key: "issues", label: "问题", defaultWidth: 196, minWidth: 150, cellRole: "full-name" },
  { key: "actions", label: "办理", required: true, fixed: "right", defaultWidth: 168, minWidth: 120, cellRole: "actions", resizable: false }
];

const batchColumns: readonly JgLedgerColumnDefinition<HistoryExpenseBatchListItem>[] = [
  { key: "batchNo", label: "批次号", required: true, fixed: "left", defaultWidth: 196, minWidth: 160, cellRole: "code" },
  { key: "statusLabel", label: "状态", defaultWidth: 124, minWidth: 100, cellRole: "short" },
  { key: "totalRows", label: "总行数", defaultWidth: 96, minWidth: 80, align: "right", cellRole: "short", sortable: true },
  { key: "activatedRows", label: "已入账", defaultWidth: 96, minWidth: 80, align: "right", cellRole: "short", sortable: true },
  { key: "pendingRows", label: "待核对", defaultWidth: 96, minWidth: 80, align: "right", cellRole: "short", sortable: true },
  { key: "createdAt", label: "创建时间", defaultWidth: 172, minWidth: 144, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 116, minWidth: 96, cellRole: "actions", resizable: false }
];

const batchTablePrefs = useTablePreferences<HistoryExpenseBatchListItem>({
  pageId: "history-expense-batches",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: batchColumns,
  defaultSort: DEFAULT_HISTORY_BATCH_SORT
});
const precheckTablePrefs = useTablePreferences<HistoryExpensePrecheckRow>({
  pageId: "history-expense-precheck",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: precheckColumns,
  defaultSort: DEFAULT_HISTORY_ROW_SORT
});
const detailTablePrefs = useTablePreferences<HistoryExpenseRowReadModel>({
  pageId: "history-expense-detail-rows",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: detailColumns,
  defaultSort: DEFAULT_HISTORY_ROW_SORT
});
const lastBatchSort = ref(batchTablePrefs.sort.value ?? { ...DEFAULT_HISTORY_BATCH_SORT });
const lastPrecheckSort = ref(precheckTablePrefs.sort.value ?? { ...DEFAULT_HISTORY_ROW_SORT });
const lastDetailSort = ref(detailTablePrefs.sort.value ?? { ...DEFAULT_HISTORY_ROW_SORT });

watch(
  () => batchTablePrefs.storageKey.value,
  () => {
    lastBatchSort.value = batchTablePrefs.sort.value ?? { ...DEFAULT_HISTORY_BATCH_SORT };
    lastPrecheckSort.value = precheckTablePrefs.sort.value ?? { ...DEFAULT_HISTORY_ROW_SORT };
    lastDetailSort.value = detailTablePrefs.sort.value ?? { ...DEFAULT_HISTORY_ROW_SORT };
  }
);

function handleBatchSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastBatchSort.value, DEFAULT_HISTORY_BATCH_SORT);
  lastBatchSort.value = resolved;
  batchTablePrefs.setSort(resolved);
}
function handleResetBatchPreferences() {
  lastBatchSort.value = { ...DEFAULT_HISTORY_BATCH_SORT };
}
function handlePrecheckSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastPrecheckSort.value, DEFAULT_HISTORY_ROW_SORT);
  lastPrecheckSort.value = resolved;
  precheckTablePrefs.setSort(resolved);
}
function handleResetPrecheckPreferences() {
  lastPrecheckSort.value = { ...DEFAULT_HISTORY_ROW_SORT };
}
function handleDetailSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastDetailSort.value, DEFAULT_HISTORY_ROW_SORT);
  lastDetailSort.value = resolved;
  detailTablePrefs.setSort(resolved);
}
function handleResetDetailPreferences() {
  lastDetailSort.value = { ...DEFAULT_HISTORY_ROW_SORT };
}

const sortedBatches = computed(() => {
  const effective = batchTablePrefs.sort.value ?? DEFAULT_HISTORY_BATCH_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...batches.value].sort((a, b) => {
    let diff = 0;
    if (effective.key === "totalRows") diff = a.totalRows - b.totalRows;
    else if (effective.key === "activatedRows") diff = a.activatedRows - b.activatedRows;
    else if (effective.key === "pendingRows") diff = a.pendingRows - b.pendingRows;
    else diff = parseSortableTimestamp(a.createdAt) - parseSortableTimestamp(b.createdAt);
    if (diff !== 0) return diff * factor;
    return b.id.localeCompare(a.id);
  });
});

const sortedPrecheckRows = computed(() => {
  const effective = precheckTablePrefs.sort.value ?? DEFAULT_HISTORY_ROW_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...(precheck.value?.rows ?? [])].sort((a, b) => {
    let diff = 0;
    if (effective.key === "occurredAt") {
      diff = parseSortableTimestamp(a.occurredAt) - parseSortableTimestamp(b.occurredAt);
    } else if (effective.key === "amount") {
      const left = parseSortableBigInt(a.amountCents);
      const right = parseSortableBigInt(b.amountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "paid") {
      const left = parseSortableBigInt(a.paidCents);
      const right = parseSortableBigInt(b.paidCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = a.rowNo - b.rowNo;
    }
    if (diff !== 0) return diff * factor;
    return a.rowNo - b.rowNo;
  });
});

const sortedDetailRows = computed(() => {
  const effective = detailTablePrefs.sort.value ?? DEFAULT_HISTORY_ROW_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...(detail.value?.rows ?? [])].sort((a, b) => {
    let diff = 0;
    if (effective.key === "occurredAt") {
      diff = parseSortableTimestamp(a.occurredAt) - parseSortableTimestamp(b.occurredAt);
    } else if (effective.key === "amount") {
      const left = parseSortableBigInt(a.amountCents);
      const right = parseSortableBigInt(b.amountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "paid") {
      const left = parseSortableBigInt(a.paidAmountCents);
      const right = parseSortableBigInt(b.paidAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = a.rowNo - b.rowNo;
    }
    if (diff !== 0) return diff * factor;
    return a.rowNo - b.rowNo;
  });
});

function rowPayeeName(values: Record<string, unknown>): string {
  const raw = values.payeeName;
  return typeof raw === "string" && raw.trim() ? raw.trim() : "—";
}

function resolveDetailRowTarget(row: HistoryExpenseRowReadModel) {
  return resolveHistoryExpenseRowTarget(row, {
    scopeKind: scopeKind.value,
    projectId: detail.value?.projectId ?? selectedProjectId.value,
    companyEntityId: detail.value?.companyEntityId ?? selectedCompanyId.value
  });
}

function amount(cents: string | null | undefined) {
  return formatCentsDisplay(cents, { emptyText: "待核对" });
}

function categoryLabel(code: string | null | undefined) {
  if (scopeKind.value === "company" && code === "project_daily_expense") return "公司日常费用";
  if (scopeKind.value === "company" && code === "other_project_cost") return "其他公司费用";
  return (
    {
      material: "材料成本",
      crew_and_labor: "班组及人工成本",
      professional_subcontract: "专业分包成本",
      machinery_and_rental: "机械设备及租赁成本",
      site_construction_and_measures: "现场施工及措施费用",
      project_daily_expense: "项目日常费用",
      construction_enterprise_deduction: "施工企业扣费",
      other_project_cost: "其他项目成本"
    } as Record<string, string>
  )[code ?? ""] ?? "待核对";
}

function statusTone(status: string) {
  if (status === "activated") return "success";
  if (status === "partially_activated") return "warning";
  return "default";
}

async function resolveDeepLinkedBatch(batchId: string, allowCrossScopeSearch: boolean) {
  if (batches.value.some((item) => item.id === batchId) && selectedScope.value) {
    await openBatch(batchId);
    return;
  }
  if (!allowCrossScopeSearch) {
    if (selectedScope.value) {
      await openBatch(batchId);
    } else {
      message.value = "未找到对应的历史费用批次，可能无查看权限或批次不存在。";
    }
    return;
  }
  for (const candidate of projects.value) {
    if (scopeKind.value === "project" && candidate.id === selectedProjectId.value) continue;
    try {
      const list = await fetchHistoryExpenseBatches(candidate.id);
      if (list.some((item) => item.id === batchId)) {
        scopeKind.value = "project";
        selectedProjectId.value = candidate.id;
        await loadProject();
        await openBatch(batchId);
        return;
      }
    } catch {
      // Ignore unauthorized scope probe and keep searching.
    }
  }
  if (canSeeCompanyHistory.value) {
    try {
      if (!companies.value.length) {
        companies.value = (await fetchCompanyEntityManagement({ status: "all" })).filter(
          (company) => company.dataStatus === "complete"
        );
      }
      for (const company of companies.value) {
        if (scopeKind.value === "company" && company.id === selectedCompanyId.value) continue;
        try {
          const list = await fetchHistoryExpenseBatches({ companyEntityId: company.id });
          if (list.some((item) => item.id === batchId)) {
            scopeKind.value = "company";
            selectedCompanyId.value = company.id;
            await loadProject();
            await openBatch(batchId);
            return;
          }
        } catch {
          // Ignore unauthorized company probe.
        }
      }
    } catch {
      // Ignore company list failure during cross-scope probe.
    }
  }
  message.value = "未找到对应的历史费用批次，可能无查看权限或批次不存在。";
}

async function loadProjects() {
  loading.value = true;
  const hasExplicitScopeQuery = Boolean(
    readSingleRouteQuery(route.query, "projectId") ||
    readSingleRouteQuery(route.query, "companyEntityId")
  );
  try {
    projects.value = await fetchProjects();
    if (selectedCompanyId.value && canSeeCompanyHistory.value) {
      scopeKind.value = "company";
      companies.value = (await fetchCompanyEntityManagement({ status: "all" })).filter(
        (company) => company.dataStatus === "complete"
      );
    } else {
      selectedProjectId.value ||= projects.value[0]?.id ?? "";
    }
    if (selectedScope.value) await loadProject();
    if (routeRecordId.value) {
      await resolveDeepLinkedBatch(routeRecordId.value, !hasExplicitScopeQuery);
    }
  } catch (error) {
    message.value = formatUnknownApiError(error, "读取项目失败");
  } finally {
    loading.value = false;
  }
}

watch(
  [
    routeRecordId,
    () => readSingleRouteQuery(route.query, "projectId"),
    () => readSingleRouteQuery(route.query, "companyEntityId")
  ],
  async ([nextRecordId, nextProjectId, nextCompanyId], [prevRecordId, prevProjectId, prevCompanyId]) => {
    if (!nextRecordId) return;
    if (
      nextRecordId === prevRecordId &&
      nextProjectId === prevProjectId &&
      nextCompanyId === prevCompanyId &&
      detail.value?.id === nextRecordId &&
      historyTab.value === "detail"
    ) {
      return;
    }
    verifyDialog.value = false;
    correctionDialog.value = false;
    historyActionMode.value = null;
    historyActionError.value = "";
    withdrawDialogVisible.value = false;
    draftEditDialogVisible.value = false;
    message.value = "";
    if (nextCompanyId && canSeeCompanyHistory.value) {
      if (!companies.value.length) {
        try {
          companies.value = (await fetchCompanyEntityManagement({ status: "all" })).filter(
            (company) => company.dataStatus === "complete"
          );
        } catch {
          // Ignore and fall back to deep-link probe.
        }
      }
      if (scopeKind.value !== "company" || selectedCompanyId.value !== nextCompanyId) {
        scopeKind.value = "company";
        selectedCompanyId.value = nextCompanyId;
        await loadProject();
      }
    } else if (nextProjectId) {
      if (scopeKind.value !== "project" || selectedProjectId.value !== nextProjectId) {
        scopeKind.value = "project";
        selectedProjectId.value = nextProjectId;
        await loadProject();
      }
    }
    const hasExplicitScopeQuery = Boolean(nextProjectId || nextCompanyId);
    await resolveDeepLinkedBatch(nextRecordId, !hasExplicitScopeQuery);
  }
);

watch(historyTab, (nextTab) => {
  if (nextTab !== "detail" && routeRecordId.value) {
    clearRouteQueryKeys(router, route, ["recordId"]);
  }
});

function closeBatchDetail() {
  detail.value = null;
  historyTab.value = "batches";
  clearRouteQueryKeys(router, route, ["recordId"]);
}

const historyExpenseLeaveGuard = useUnsavedChangesGuard({
  isDirty: computed(() => Boolean(pasteText.value.trim() || excelFiles.value.length > 0)),
  message: "当前历史费用登记有尚未提交的表格或粘贴数据，离开后将丢失，确定要离开吗？"
});

async function loadProject() {
  const scope = selectedScope.value;
  if (!scope) return;
  loading.value = true;
  message.value = "";
  try {
    const [cap, list, ledger] = await Promise.all([
      fetchHistoryExpenseCapability(scope),
      fetchHistoryExpenseBatches(scope),
      typeof scope === "string" ? null : fetchCompanyHistoryExpenseLedger(scope.companyEntityId)
    ]);
    capability.value = cap;
    batches.value = list;
    companyLedger.value = ledger;
    detail.value = null;
    if (historyTab.value === "detail") {
      historyTab.value = "batches";
    }
    precheck.value = null;
    excelPreview.value = null;
  } catch (error) {
    message.value = formatUnknownApiError(error, "读取历史费用批次失败");
  } finally {
    loading.value = false;
  }
}

function setExcelFiles(files: JgUploaderFileItem[]) {
  excelFiles.value = files;
  excelPreview.value = null;
  precheck.value = null;
  excelError.value = "";
}

function onProjectChange() {
  setExcelFiles([]);
  pasteText.value = "";
  capability.value = null;
  batches.value = [];
  detail.value = null;
  companyLedger.value = null;
  if (historyTab.value === "detail") {
    historyTab.value = "batches";
  }
  clearRouteQueryKeys(router, route, ["recordId"]);
  if (selectedScope.value) void loadProject();
}

async function changeScope() {
  if (scopeKind.value === "company") {
    loading.value = true;
    try {
      companies.value = (await fetchCompanyEntityManagement({ status: "all" })).filter(company => company.dataStatus === "complete");
      selectedCompanyId.value ||= companies.value[0]?.id ?? "";
    } catch (error) {
      message.value = formatUnknownApiError(error, "读取我方公司主体失败");
    } finally {
      loading.value = false;
    }
  }
  onProjectChange();
}

async function downloadTemplate() {
  const currentCapability = capability.value;
  const operationAllowed = currentCapability?.actions.manage;
  if (!operationAllowed) {
    toastWarning("当前岗位无历史费用登记权限");
    return;
  }
  downloadingTemplate.value = true;
  excelError.value = "";
  try {
    const blob = await downloadHistoryExpenseTemplate(selectedScope.value);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "历史费用导入模板.xlsx";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    excelError.value = formatUnknownApiError(error, "下载历史费用导入模板失败");
  } finally {
    downloadingTemplate.value = false;
  }
}

function parsePasteRows(): HistoryExpenseRowInput[] {
  return pasteText.value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const cells = line.split(/\t|\s*\|\s*/).map((cell) => cell.trim());
      const [
        businessRef,
        occurredAt,
        purpose,
        category,
        amountYuan,
        paymentStatus,
        paidAmountYuan,
        payerCompanyName,
        payeeName,
        costBearingCompanyName,
        sourceDescription
      ] = cells;
      return {
        values: {
          businessRef,
          occurredAt,
          purpose,
          costCategoryCode: categoryAliases[category ?? ""] ?? category ?? "",
          amountYuan,
          paymentStatus: paymentAliases[paymentStatus ?? ""] ?? paymentStatus ?? "unknown",
          paidAmountYuan: paidAmountYuan || null,
          payerCompanyName: payerCompanyName || null,
          payeeName: payeeName || null,
          costBearingCompanyName: costBearingCompanyName || null,
          sourceDescription
        }
      };
    });
}

async function runPrecheck() {
  const currentCapability = capability.value;
  const operationAllowed = currentCapability?.actions.manage;
  if (!operationAllowed) {
    toastWarning("当前岗位无历史费用登记权限");
    return;
  }
  const rows = parsePasteRows();
  if (!rows.length) {
    message.value = "请先粘贴至少一行历史费用";
    return;
  }
  actionLoading.value = true;
  message.value = "";
  try {
    precheck.value = await precheckHistoryExpenses(selectedScope.value, rows);
    toastSuccess(
      `预检完成：${precheck.value.summary.totalRows} 行，阻断 ${precheck.value.blockingRows} 行`
    );
  } catch (error) {
    message.value = formatUnknownApiError(error, "历史费用预检失败");
  } finally {
    actionLoading.value = false;
  }
}

async function runExcelPrecheck(selectedFiles?: File[]) {
  const currentCapability = capability.value;
  const operationAllowed = currentCapability?.actions.manage;
  if (!operationAllowed) {
    toastWarning("当前岗位无历史费用登记权限");
    return;
  }
  const file =
    selectedFiles?.[0] ??
    (excelFiles.value[0]?.localFile instanceof File
      ? excelFiles.value[0].localFile
      : undefined);
  if (!file) {
    excelError.value = "未读取到所选文件，请重新选择";
    return;
  }
  actionLoading.value = true;
  excelError.value = "";
  excelPreview.value = null;
  precheck.value = null;
  try {
    const imported = await precheckHistoryExpenseExcel(selectedScope.value, file);
    excelPreview.value = imported;
    precheck.value = imported.precheck;
    toastSuccess(
      `预检完成：${imported.precheck.summary.totalRows} 行，阻断 ${imported.precheck.blockingRows} 行`
    );
  } catch (error) {
    excelError.value = formatUnknownApiError(error, "历史费用 Excel 预检失败");
  } finally {
    actionLoading.value = false;
  }
}

async function createBatch() {
  const currentCapability = capability.value;
  const operationAllowed = currentCapability?.actions.manage;
  if (!operationAllowed) {
    toastWarning("当前岗位无历史费用登记权限");
    return;
  }
  const rows = excelFiles.value.length ? excelPreview.value?.rows : parsePasteRows();
  if (!rows?.length) {
    message.value = excelFiles.value.length ? "请先预检所选 Excel 文件" : "请先粘贴至少一行历史费用";
    return;
  }
  actionLoading.value = true;
  message.value = "";
  try {
    const created = await createHistoryExpenseBatch(selectedScope.value, rows);
    toastSuccess(created.idempotent ? "相同内容已导入过，已打开原批次" : "批次已创建，请财务逐行核实");
    historyExpenseLeaveGuard.markSubmitted();
    await loadProject();
    await openBatch(created.id);
    setExcelFiles([]);
    pasteText.value = "";
    historyExpenseLeaveGuard.resetSubmitted();
  } catch (error) {
    message.value = formatUnknownApiError(error, "创建历史费用批次失败");
  } finally {
    actionLoading.value = false;
  }
}

function onBatchRowClick(context: unknown) {
  const row = (context as { row?: HistoryExpenseBatchListItem } | null | undefined)?.row;
  if (row?.id) void openBatch(row.id);
}

async function openBatch(batchId: string) {
  loading.value = true;
  try {
    detail.value = await fetchHistoryExpenseBatch(selectedScope.value, batchId);
    historyTab.value = "detail";
  } catch (error) {
    message.value = formatUnknownApiError(error, "读取历史费用批次详情失败");
  } finally {
    loading.value = false;
  }
}

function openVerify(row: HistoryExpenseRowReadModel) {
  verifyTarget.value = row;
  verifyOutcome.value = "verified";
  verifyNote.value = "";
  verifyError.value = "";
  verifySource.value = String(row.values.sourceDescription ?? "");
  verifyDialog.value = true;
}

async function submitVerify() {
  const currentCapability = capability.value;
  const operationAllowed = currentCapability?.actions.verify;
  if (!operationAllowed) {
    verifyError.value = "当前岗位无历史费用核实权限";
    return;
  }
  const target = verifyTarget.value;
  if (!target) return;
  if (verifyOutcome.value !== "verified" && !verifyNote.value.trim()) {
    verifyError.value = "请填写待核对或未发生的核实说明";
    return;
  }
  verifyError.value = "";
  actionLoading.value = true;
  try {
    detail.value = await verifyHistoryExpenseRow(
      selectedScope.value,
      detail.value!.id,
      target.id,
      {
        expectedRevision: target.revision,
        reviewOutcome: verifyOutcome.value,
        note: verifyNote.value.trim() || undefined,
        ...(verifyOutcome.value === "not_occurred"
          ? { values: { ...target.values, amountYuan: "0", paidAmountYuan: null } }
          : scopeKind.value === "company" && verifySource.value.trim()
            ? { values: { sourceDescription: verifySource.value.trim() } }
            : {})
      }
    );
    verifyDialog.value = false;
    toastSuccess("核实结果已保存");
    const batchId = detail.value.id;
    await loadProject();
    await openBatch(batchId);
  } catch (error) {
    verifyError.value = formatUnknownApiError(error, "保存核实结果失败");
  } finally {
    actionLoading.value = false;
  }
}

function openCorrection(row: HistoryExpenseRowReadModel) {
  correctionTarget.value = row;
  correctionReason.value = "";
  correctionError.value = "";
  correctionAmount.value = String(row.values.amountYuan ?? "");
  correctionPaymentStatus.value = row.paymentStatus;
  correctionPaidAmount.value = String(row.values.paidAmountYuan ?? "");
  correctionPayer.value = String(row.values.payerCompanyName ?? "");
  correctionCompany.value = String(row.values.costBearingCompanyName ?? "");
  correctionPayee.value = String(row.values.payeeName ?? "");
  correctionSource.value = String(row.values.sourceDescription ?? "");
  correctionDialog.value = true;
}

async function submitCorrection() {
  const currentCapability = capability.value;
  const operationAllowed = currentCapability?.actions.correct;
  if (!operationAllowed || !detail.value || !correctionTarget.value) return;
  if (!correctionReason.value.trim()) {
    correctionError.value = "请填写更正原因";
    return;
  }
  correctionError.value = "";
  actionLoading.value = true;
  try {
    detail.value = await correctHistoryExpenseRow(
      selectedScope.value,
      detail.value.id,
      correctionTarget.value.id,
      {
        expectedRevision: correctionTarget.value.revision,
        reason: correctionReason.value.trim(),
        values: {
          amountYuan: correctionAmount.value,
          paymentStatus: correctionPaymentStatus.value,
          paidAmountYuan: correctionPaidAmount.value || null,
          payerCompanyName: correctionPayer.value || null,
          costBearingCompanyName: scopeKind.value === "company" ? null : correctionCompany.value || null,
          payeeName: correctionPayee.value || null,
          sourceDescription: correctionSource.value
        }
      }
    );
    correctionDialog.value = false;
    toastSuccess("已按反转 + 重登更正，原行与复核事实保留");
    const batchId = detail.value.id;
    await loadProject();
    await openBatch(batchId);
  } catch (error) {
    correctionError.value = formatUnknownApiError(error, "更正已入账历史费用失败");
  } finally {
    actionLoading.value = false;
  }
}

const historyActionMode = ref<"confirm" | "activate" | null>(null);
const historyActionError = ref("");
const verifyError = ref("");
const correctionError = ref("");
const withdrawDialogVisible = ref(false);
const withdrawDialogError = ref("");
const draftEditDialogVisible = ref(false);
const draftEditTarget = ref<HistoryExpenseRowReadModel | null>(null);
const draftEditError = ref("");
const draftEditAmount = ref("");
const draftEditPaymentStatus = ref<HistoryExpensePaymentStatus>("paid");
const draftEditPaidAmount = ref("");
const draftEditPayee = ref("");
const draftEditSource = ref("");

const withdrawDialogFacts = computed<ApprovalWithdrawFact[]>(() => {
  if (!detail.value) return [];
  return [
    { label: "补录批次", value: detail.value.batchNo, emphasis: true },
    { label: "费用归属", value: currentScopeLabel.value },
    { label: "总行数", value: `${detail.value.totalRows} 行` }
  ];
});

function openWithdrawDialog() {
  if (!detail.value?.canWithdraw || actionLoading.value) return;
  withdrawDialogError.value = "";
  withdrawDialogVisible.value = true;
}

async function withdrawHistoryExpenseBatchWithCapability(
  scope: HistoryExpenseScope,
  batchId: string,
  payload: Parameters<typeof withdrawHistoryExpenseBatch>[2]
) {
  const capability = await fetchHistoryExpenseBatch(scope, batchId);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前历史费用批次状态或岗位无权撤回");
  return withdrawHistoryExpenseBatch(scope, batchId, payload);
}

async function updateHistoryExpenseDraftRowWithCapability(
  scope: HistoryExpenseScope,
  batchId: string,
  rowId: string,
  payload: Parameters<typeof updateHistoryExpenseDraftRow>[3]
) {
  const capability = await fetchHistoryExpenseBatch(scope, batchId);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前历史费用批次状态或岗位不允许编辑草稿");
  return updateHistoryExpenseDraftRow(scope, batchId, rowId, payload);
}

async function resubmitHistoryExpenseBatchWithCapability(
  scope: HistoryExpenseScope,
  batchId: string,
  payload: Parameters<typeof resubmitHistoryExpenseBatch>[2]
) {
  const capability = await fetchHistoryExpenseBatch(scope, batchId);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前历史费用批次状态或岗位不允许重新提交");
  return resubmitHistoryExpenseBatch(scope, batchId, payload);
}

async function abandonHistoryExpenseBatchWithCapability(
  scope: HistoryExpenseScope,
  batchId: string,
  payload: Parameters<typeof abandonHistoryExpenseBatch>[2]
) {
  const capability = await fetchHistoryExpenseBatch(scope, batchId);
  const operationAllowed = capability.canAbandon;
  if (!operationAllowed) throw new Error("当前历史费用批次状态或岗位不允许放弃草稿");
  return abandonHistoryExpenseBatch(scope, batchId, payload);
}

async function refreshHistoryBatchDetail(updated: HistoryExpenseBatchReadModel) {
  await loadProject();
  try {
    await openBatch(updated.id);
  } catch {
    detail.value = updated;
    historyTab.value = "detail";
  }
}

async function submitWithdraw(reason: string) {
  if (!detail.value?.canWithdraw || actionLoading.value) return;
  actionLoading.value = true;
  withdrawDialogError.value = "";
  try {
    const updated = await withdrawHistoryExpenseBatchWithCapability(selectedScope.value, detail.value.id, {
      expectedRevision: detail.value.revision,
      reason
    });
    detail.value = updated;
    withdrawDialogVisible.value = false;
    toastSuccess("公司历史费用批次已撤回至草稿，可修改明细后重新提交或放弃");
    await refreshHistoryBatchDetail(updated);
  } catch (error) {
    withdrawDialogError.value = formatUnknownApiError(error, "撤回历史费用批次失败");
  } finally {
    actionLoading.value = false;
  }
}

function openDraftRowEdit(row: HistoryExpenseRowReadModel) {
  if (!detail.value?.canEditDraft || actionLoading.value) return;
  draftEditTarget.value = row;
  draftEditError.value = "";
  draftEditAmount.value = row.amountCents ? centsTextToYuanText(row.amountCents).replaceAll(",", "") : "";
  draftEditPaymentStatus.value = row.paymentStatus;
  draftEditPaidAmount.value = row.paidAmountCents ? centsTextToYuanText(row.paidAmountCents).replaceAll(",", "") : "";
  draftEditPayee.value = String(row.values.payeeName ?? "");
  draftEditSource.value = String(row.values.sourceDescription ?? "");
  draftEditDialogVisible.value = true;
}

async function submitDraftRowEdit() {
  if (!detail.value?.canEditDraft || !draftEditTarget.value || actionLoading.value) return;
  actionLoading.value = true;
  draftEditError.value = "";
  try {
    const updated = await updateHistoryExpenseDraftRowWithCapability(
      selectedScope.value,
      detail.value.id,
      draftEditTarget.value.id,
      {
        expectedRevision: draftEditTarget.value.revision,
        values: {
          amountYuan: draftEditAmount.value,
          paymentStatus: draftEditPaymentStatus.value,
          paidAmountYuan: draftEditPaidAmount.value || null,
          payeeName: draftEditPayee.value || null,
          sourceDescription: draftEditSource.value
        }
      }
    );
    detail.value = updated;
    draftEditDialogVisible.value = false;
    toastSuccess("草稿行已更新");
    await refreshHistoryBatchDetail(updated);
  } catch (error) {
    draftEditError.value = formatUnknownApiError(error, "保存历史费用草稿行失败");
  } finally {
    actionLoading.value = false;
  }
}

async function submitResubmit() {
  if (!detail.value?.canResubmit || actionLoading.value) return;
  actionLoading.value = true;
  message.value = "";
  try {
    const updated = await resubmitHistoryExpenseBatchWithCapability(selectedScope.value, detail.value.id, {
      expectedRevision: detail.value.revision
    });
    detail.value = updated;
    toastSuccess("公司历史费用批次已重新提交复核");
    await refreshHistoryBatchDetail(updated);
  } catch (error) {
    message.value = formatUnknownApiError(error, "重新提交历史费用批次失败");
  } finally {
    actionLoading.value = false;
  }
}

async function submitAbandon() {
  if (!detail.value?.canAbandon || actionLoading.value) return;
  actionLoading.value = true;
  message.value = "";
  try {
    const updated = await abandonHistoryExpenseBatchWithCapability(selectedScope.value, detail.value.id, {
      expectedRevision: detail.value.revision
    });
    detail.value = updated;
    toastSuccess("公司历史费用草稿批次已放弃");
    await loadProject();
    historyTab.value = "batches";
    clearRouteQueryKeys(router, route, ["recordId"]);
  } catch (error) {
    message.value = formatUnknownApiError(error, "放弃历史费用草稿批次失败");
  } finally {
    actionLoading.value = false;
  }
}

const currentScopeLabel = computed(() => {
  if (scopeKind.value === "company") {
    return companyOptions.value.find((item) => item.value === selectedCompanyId.value)?.label ?? "公司日常费用";
  }
  return projectOptions.value.find((item) => item.value === selectedProjectId.value)?.label ?? "项目历史费用";
});

const historyActionFacts = computed<SensitiveActionFact[]>(() => {
  if (!detail.value || !historyActionMode.value) return [];
  if (historyActionMode.value === "confirm") {
    return [
      { label: "补录批次", value: detail.value.batchNo },
      { label: "费用归属", value: currentScopeLabel.value },
      { label: "总行数 / 已核实待入账", value: `${detail.value.totalRows} 行 / ${detail.value.verifiedRows} 行` },
      { label: "已核实金额", value: amount(detail.value.summary.verifiedAmountCents), emphasis: true },
      { label: "待核对行数", value: `${detail.value.pendingRows} 行` }
    ];
  }
  return [
    { label: "补录批次", value: detail.value.batchNo },
    { label: "费用归属", value: currentScopeLabel.value },
    { label: "本次入账已核实行", value: `${detail.value.verifiedRows} 行` },
    { label: "已核实入账金额", value: amount(detail.value.summary.verifiedAmountCents), emphasis: true },
    { label: "待核对保留行数", value: `${detail.value.pendingRows} 行` }
  ];
});

function openHistoryActionDialog(mode: "confirm" | "activate") {
  if (!detail.value || actionLoading.value) return;
  const allowed = mode === "confirm" ? capability.value?.actions.confirm : capability.value?.actions.activate;
  if (!allowed) return;
  historyActionError.value = "";
  historyActionMode.value = mode;
}

function closeHistoryActionDialog() {
  if (actionLoading.value) return;
  historyActionError.value = "";
  historyActionMode.value = null;
}

const currentBatchBusinessType = computed(() =>
  scopeKind.value === "company" ? "company_history_expense_batch" : "operating_takeover_batch"
);

async function submitConfirm(values: { reason: string }) {
  const currentCapability = capability.value;
  const operationAllowed = currentCapability?.actions.confirm;
  if (!operationAllowed || !detail.value) return;
  const batchId = detail.value.id;
  const batchBusinessType = currentBatchBusinessType.value;
  actionLoading.value = true;
  historyActionError.value = "";
  try {
    await confirmHistoryExpenseBatch(selectedScope.value, detail.value.id, {
      expectedRevision: detail.value.revision,
      idempotencyKey: crypto.randomUUID(),
      note: values.reason.trim() || "主管复核历史费用行"
    });
    historyActionMode.value = null;
    toastSuccess("主管复核已记录");
    await openBatch(batchId);
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "confirm",
          businessType: batchBusinessType,
          businessId: batchId,
          routeFullPath: route.fullPath ?? ""
        },
        { userId: auth?.user?.id }
      );
    }
  } catch (error) {
    if (getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(error, {
        action: "confirm",
        businessType: batchBusinessType,
        businessId: batchId,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        historyActionMode.value = null;
        historyActionError.value = "";
        return;
      }
    }
    const errorText = formatUnknownApiError(error, "主管复核失败");
    historyActionError.value = errorText;
    message.value = errorText;
  } finally {
    actionLoading.value = false;
  }
}

async function submitActivate(values: { password: string }) {
  const currentCapability = capability.value;
  const operationAllowed = currentCapability?.actions.activate;
  if (!operationAllowed || !detail.value) return;
  const batchId = detail.value.id;
  const batchBusinessType = currentBatchBusinessType.value;
  actionLoading.value = true;
  historyActionError.value = "";
  try {
    if (auth) await auth.verifyUnlockPassword(values.password);
    detail.value = await activateHistoryExpenseBatch(
      selectedScope.value,
      detail.value.id,
      { expectedRevision: detail.value.revision }
    );
    historyActionMode.value = null;
    toastSuccess("已核实行已入账，待核对行保留");
    if (scopeKind.value === "company") {
      await loadProject();
      await openBatch(batchId);
    }
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "activate",
          businessType: batchBusinessType,
          businessId: batchId,
          routeFullPath: route.fullPath ?? ""
        },
        { userId: auth?.user?.id }
      );
    }
  } catch (error) {
    if (getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(error, {
        action: "activate",
        businessType: batchBusinessType,
        businessId: batchId,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        historyActionMode.value = null;
        historyActionError.value = "";
        return;
      }
    }
    const errorText = formatUnknownApiError(error, "历史费用入账失败");
    historyActionError.value = errorText;
    message.value = errorText;
  } finally {
    actionLoading.value = false;
  }
}

function formatCreatedAt(value: string | null | undefined) {
  return formatBeijingDateTime(value);
}

onMounted(loadProjects);
</script>

<template>
  <section class="jg-responsive-detail history-expense">
    <JgPageHeader title="历史无合同费用补录">
      <template #actions>
        <details class="history-rules-toggle">
          <summary>补录与入账说明</summary>
          <div class="history-rules-body">
            <p>按项目或实际承担公司登记历史无合同费用，财务逐行核实后由主管复核入账。</p>
            <p>历史费用不补造合同、不要求结算；付款状态不清楚时选择「付款状态待核对」，系统不会当作已付或未付。</p>
          </div>
        </details>
        <t-button
          v-if="selectedScope && capability?.actions.manage"
          theme="primary"
          @click="historyTab = 'import'"
        >
          批量登记费用
        </t-button>
      </template>
    </JgPageHeader>

    <t-alert v-if="message" theme="error" :close="false">{{ message }}</t-alert>

    <section class="jg-ledger-card history-ledger-card">
      <div class="jg-ledger-card__tabs">
        <div class="history-tabs-bar" role="tablist" aria-label="历史无合同费用补录视图">
          <t-button
            variant="text"
            size="small"
            role="tab"
            :class="['history-tab', { 'is-active': historyTab === 'batches' }]"
            :aria-selected="historyTab === 'batches'"
            @click="historyTab = 'batches'"
          >
            <span>补录批次</span>
            <span class="history-tab__count">{{ batches.length }}</span>
          </t-button>
          <t-button
            v-if="selectedScope && capability?.actions.manage"
            variant="text"
            size="small"
            role="tab"
            :class="['history-tab', { 'is-active': historyTab === 'import' }]"
            :aria-selected="historyTab === 'import'"
            @click="historyTab = 'import'"
          >
            <span>批量导入 / 粘贴预检</span>
          </t-button>
          <t-button
            v-if="detail"
            variant="text"
            size="small"
            role="tab"
            :class="['history-tab', { 'is-active': historyTab === 'detail' }]"
            :aria-selected="historyTab === 'detail'"
            @click="historyTab = 'detail'"
          >
            <span>批次明细 · {{ detail.batchNo }}</span>
          </t-button>
        </div>
      </div>

      <div class="jg-ledger-card__toolbar history-toolbar">
        <div class="scope-row">
          <t-radio-group
            v-if="canSeeCompanyHistory"
            v-model="scopeKind"
            variant="default-filled"
            size="small"
            :disabled="loading || actionLoading"
            @change="changeScope"
          >
            <t-radio-button value="project">项目费用</t-radio-button>
            <t-radio-button value="company">公司日常费用</t-radio-button>
          </t-radio-group>
          <label v-if="scopeKind === 'project'" class="scope-select">
            <span class="sr-only">项目</span>
            <t-select
              v-model="selectedProjectId"
              :options="projectOptions"
              :loading="loading"
              filterable
              placeholder="选择项目"
              :disabled="loading || actionLoading"
              @change="onProjectChange"
            />
          </label>
          <label v-else class="scope-select">
            <span class="sr-only">实际承担公司</span>
            <t-select
              v-model="selectedCompanyId"
              :options="companyOptions"
              :loading="loading"
              filterable
              placeholder="选择实际承担公司"
              :disabled="loading || actionLoading"
              @change="onProjectChange"
            />
          </label>
          <span class="history-summary-hint">
            共 {{ batches.length }} 个补录批次
            <template v-if="scopeKind === 'company'"> · 公司日常费用不关联项目</template>
          </span>
        </div>
      </div>

      <div v-if="companyLedger && historyTab === 'batches'" class="history-company-strip">
        <span>历史费用净成本 <strong class="jg-amount">{{ amount(companyLedger.costCents) }}</strong></span>
        <span class="history-sep">·</span>
        <span>历史已付 <strong class="jg-amount">{{ amount(companyLedger.paidCents) }}</strong></span>
        <span class="history-sep">·</span>
        <span>历史未付余额 <strong class="jg-amount">{{ amount(companyLedger.outstandingCents) }}</strong></span>
        <span class="history-sep">·</span>
        <span>付款状态待核对 <strong class="jg-amount">{{ amount(companyLedger.unknownPaymentCostCents) }}</strong></span>
      </div>

      <div v-show="historyTab === 'batches'" class="history-pane jg-table-region">
        <div v-if="mobile" class="batch-mobile-list">
          <BusinessMobileCards
            :items="mobileBatches"
            :loading="loading"
            empty-text="暂无历史费用批次"
            @open="openBatch"
          />
        </div>
        <JgLedgerTable
          v-else
          row-key="id"
          size="small"
          scroll-mode="viewport"
          hover
          :preferences="batchTablePrefs"
          :data="sortedBatches"
          :loading="loading"
          empty="暂无历史费用批次"
          @row-click="onBatchRowClick"
          @sort-change="handleBatchSortChange"
          @reset-preferences="handleResetBatchPreferences"
        >
          <template #batchNo="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="history_expense"
              :record-id="row.id"
              :route-context="scopeKind === 'company' ? { companyEntityId: selectedCompanyId } : { projectId: selectedProjectId }"
              :label="row.batchNo"
              mono
              stop-propagation
            />
          </template>
          <template #statusLabel="{ row }">
            <t-tag size="small" :theme="statusTone(row.status)" variant="light">{{ row.statusLabel }}</t-tag>
          </template>
          <template #createdAt="{ row }">
            <span class="jg-mono-code">{{ formatCreatedAt(row.createdAt) }}</span>
          </template>
          <template #actions="{ row }">
            <t-space size="small">
              <JgBusinessRecordLink
                :new-tab="true"
                business-type="history_expense"
                :record-id="row.id"
                :route-context="scopeKind === 'company' ? { companyEntityId: selectedCompanyId } : { projectId: selectedProjectId }"
                size="small"
                label="查看批次"
                stop-propagation
              />
            </t-space>
          </template>
        </JgLedgerTable>
      </div>

      <div
        v-show="historyTab === 'import'"
        v-if="selectedScope && capability?.actions.manage"
        class="history-pane history-form-pane"
      >
        <div class="history-import-inner">
          <p class="helper-text">
            每行一条，列顺序：业务编号 / 发生日期 / 用途 / 类别 / 金额 / 付款情况 / 已付金额 / 付款公司 / 收款方 / 承担公司 / 已有依据。
            可使用 Excel 模板或直接粘贴（Tab 分隔）。付款公司可留空，待核对不影响费用与实付确认。
          </p>
          <div class="form-actions">
            <t-button variant="outline" :loading="downloadingTemplate" @click="downloadTemplate">下载 Excel 模板</t-button>
            <JgFileUploader
              :model-value="excelFiles"
              variant="compact"
              :max="1"
              accept=".xlsx"
              :max-bytes="10 * 1024 * 1024"
              :defer-upload="true"
              :compress-images="false"
              :enable-paste="false"
              :enable-mobile-camera="false"
              :disabled="actionLoading"
              :loading="actionLoading"
              select-button-text="选择或拖入 Excel (.xlsx)"
              hint="支持 .xlsx（不超过 10 MB），选入或拖入后自动预检"
              @update:model-value="setExcelFiles"
              @select-files="runExcelPrecheck"
              @error="(msg) => { excelError = msg; }"
            />
          </div>
          <t-alert v-if="excelError" theme="error" :close="false">{{ excelError }}</t-alert>
          <t-textarea
            v-if="!excelFiles.length"
            v-model="pasteText"
            :autosize="{ minRows: 6, maxRows: 18 }"
            placeholder="历史费用-001	2026-08-01	临时用工	班组及人工成本	1000.00	已付款	1000.00	甲方公司	劳务队	甲方公司	原始签收单"
          />
          <div class="form-actions">
            <t-button v-if="!excelFiles.length" variant="outline" :loading="actionLoading" @click="runPrecheck">预检</t-button>
            <t-button
              theme="primary"
              :loading="actionLoading"
              :disabled="excelFiles.length > 0 && !excelPreview"
              @click="createBatch"
            >创建批次</t-button>
          </div>
        </div>

        <div v-if="precheck" class="precheck">
          <p class="helper-text">
            预检 {{ precheck.summary.totalRows }} 行，阻断 {{ precheck.blockingRows }} 行，提醒
            {{ precheck.warningRows }} 行；起草前不写任何正式事实。
          </p>
          <div class="jg-table-region">
            <JgLedgerTable
              row-key="rowNo"
              size="small"
              hover
              :preferences="precheckTablePrefs"
              :data="sortedPrecheckRows"
              :loading="actionLoading"
              @sort-change="handlePrecheckSortChange"
              @reset-preferences="handleResetPrecheckPreferences"
            >
            <template #rowNo="{ row }">{{ excelPreview?.worksheetRows[row.rowNo - 1] ?? row.rowNo }}</template>
            <template #purpose="{ row }"><JgLedgerSummaryCell :text="String(row.values.purpose ?? '')" /></template>
            <template #payeeName="{ row }">{{ rowPayeeName(row.values) }}</template>
            <template #category="{ row }">{{ categoryLabel(row.costCategoryCode) }}</template>
            <template #amount="{ row }"><span class="jg-amount jg-money">{{ amount(row.amountCents) }}</span></template>
            <template #payment="{ row }">{{ paymentLabels[row.paymentStatus] ?? "状态待核对" }}</template>
            <template #paid="{ row }"><span class="jg-amount jg-money">{{ amount(row.paidCents) }}</span></template>
            <template #company="{ row }">
              {{ row.values.costBearingCompanyName || "待核对" }} / {{ row.values.payerCompanyName || "来源待核对" }}
            </template>
            <template #review>待核实</template>
            <template #issues="{ row }">
              <span v-if="!row.issues.length">—</span>
              <t-tag v-for="issue in row.issues" :key="issue.code" size="small" :theme="issue.severity === 'error' ? 'danger' : 'warning'" variant="light">
                {{ issue.message }}
              </t-tag>
            </template>
            <template #actions>—</template>
            </JgLedgerTable>
          </div>
        </div>
      </div>

      <div v-if="detail && historyTab === 'detail'" class="history-pane history-detail-pane">
        <div class="history-detail-head">
          <div class="summary">
            <div><span>总行数</span><strong>{{ detail.totalRows }}</strong></div>
            <div><span>已入账</span><strong>{{ detail.activatedRows }}</strong></div>
            <div><span>已核实待入账</span><strong>{{ detail.verifiedRows }}</strong></div>
            <div><span>待核对</span><strong>{{ detail.pendingRows }}</strong></div>
            <div><span>已确认成本</span><strong>{{ amount(detail.summary.postedAmountCents) }}</strong></div>
            <div><span>待核对金额</span><strong>{{ amount(detail.summary.pendingAmountCents) }}</strong></div>
          </div>
          <div class="history-detail-bar">
            <span class="helper-text">
              状态：{{ detail.statusLabel }}；付款状态待核对 {{ detail.summary.unknownPaymentRows }} 行；
              显式 0 未发生 {{ detail.summary.notOccurredRows }} 行；来源待核对 {{ detail.summary.pendingSourceRows }} 行。
            </span>
            <div class="form-actions">
              <t-button variant="outline" @click="closeBatchDetail">
                关闭批次详情
              </t-button>
              <t-button
                v-if="detail.canWithdraw"
                theme="warning"
                variant="outline"
                :loading="actionLoading"
                @click="openWithdrawDialog"
              >
                撤回至草稿
              </t-button>
              <t-button
                v-if="detail.canResubmit"
                theme="primary"
                :loading="actionLoading"
                @click="submitResubmit"
              >
                重新提交复核
              </t-button>
              <t-popconfirm
                v-if="detail.canAbandon"
                content="确认放弃该历史费用草稿批次？放弃后将不可继续核实或入账。"
                @confirm="submitAbandon"
              >
                <t-button theme="danger" variant="outline" :disabled="actionLoading">
                  放弃批次
                </t-button>
              </t-popconfirm>
              <t-button v-if="detail.canConfirm" theme="primary" :loading="actionLoading" @click="openHistoryActionDialog('confirm')">
                主管复核
              </t-button>
              <t-button v-if="detail.canActivate" theme="primary" :loading="actionLoading" @click="openHistoryActionDialog('activate')">
                入账已核实行
              </t-button>
            </div>
          </div>
        </div>
        <div class="jg-table-region">
          <JgLedgerTable
            row-key="id"
            size="small"
            hover
            :preferences="detailTablePrefs"
            :data="sortedDetailRows"
            :loading="loading"
            @sort-change="handleDetailSortChange"
            @reset-preferences="handleResetDetailPreferences"
          >
          <template #businessRef="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="resolveDetailRowTarget(row)"
              :label="row.businessRef || '—'"
              mono
            />
          </template>
          <template #purpose="{ row }"><JgLedgerSummaryCell :text="String(row.values.purpose ?? '')" /></template>
          <template #payeeName="{ row }">{{ rowPayeeName(row.values) }}</template>
          <template #category="{ row }">{{ categoryLabel(row.costCategoryCode) }}</template>
          <template #amount="{ row }"><span class="jg-amount jg-money">{{ amount(row.amountCents) }}</span></template>
          <template #payment="{ row }">{{ row.paymentStatusLabel }}</template>
          <template #paid="{ row }"><span class="jg-amount jg-money">{{ amount(row.paidAmountCents) }}</span></template>
          <template #company="{ row }">
            {{ row.values.costBearingCompanyName || "承担公司待核对" }} / {{ row.values.payerCompanyName || "付款来源待核对" }}
          </template>
          <template #review="{ row }">
            <t-tag size="small" :theme="row.reviewStatus === 'activated' ? 'success' : row.reviewStatus === 'verified' ? 'primary' : row.reviewStatus === 'not_occurred' || row.reviewStatus === 'corrected' ? 'default' : 'warning'" variant="light">
              {{ row.reviewStatusLabel }}
            </t-tag>
            <div v-if="row.reviewConclusion" class="note">{{ row.reviewConclusion }}</div>
          </template>
          <template #issues="{ row }">
            <span v-if="!row.issues.length">—</span>
            <t-tag v-for="issue in row.issues" :key="issue.code" size="small" :theme="issue.severity === 'error' ? 'danger' : 'warning'" variant="light">
              {{ issue.message }}
            </t-tag>
          </template>
          <template #actions="{ row }">
            <t-space size="small">
              <t-button
                v-if="detail.canEditDraft && !row.generatedFactId"
                size="small"
                variant="outline"
                @click="openDraftRowEdit(row)"
              >
                编辑草稿行
              </t-button>
              <t-button
                v-if="detail.canVerify && !row.generatedFactId"
                size="small"
                variant="outline"
                @click="openVerify(row)"
              >
                核实
              </t-button>
              <t-button
                v-if="detail.canCorrect && row.generatedFactId && row.reviewStatus !== 'corrected'"
                size="small"
                variant="outline"
                @click="openCorrection(row)"
              >
                更正
              </t-button>
              <JgBusinessRecordLink
                v-if="row.generatedFactId && row.reviewStatus !== 'corrected'"
                :new-tab="true"
                :to="resolveDetailRowTarget(row)"
                size="small"
                label="查看原单"
              />
            </t-space>
          </template>
          </JgLedgerTable>
        </div>
      </div>
    </section>

    <ApprovalProgressPanel
      v-if="detail?.id"
      :business-type="scopeKind === 'company' ? 'company_history_expense_batch' : 'operating_takeover_batch'"
      :business-id="detail.id"
      :refresh-key="`${scopeKind}:${detail.id}:${detail.status}:${detail.revision ?? ''}`"
    />

    <t-dialog attach="body" v-model:visible="correctionDialog" header="更正已入账历史费用" :confirm-btn="{ loading: actionLoading }" @confirm="submitCorrection">
      <t-alert v-if="correctionError" theme="error" :message="correctionError" />
      <p v-if="correctionTarget" class="helper-text">
        第 {{ correctionTarget.rowNo }} 行 {{ correctionTarget.businessRef }} 已入账；更正会先冲销原事实再按新金额重登，原行和复核记录保留。
      </p>
      <label class="field">
        <span>更正原因</span>
        <t-textarea v-model="correctionReason" placeholder="请说明依据和更正原因" />
      </label>
      <label class="field">
        <span>更正后金额</span>
        <JgMoneyInput
          v-model="correctionAmount"
          unit="yuan"
          placeholder="例如 700.00"
        />
      </label>
      <label class="field">
        <span>付款情况</span>
        <t-select
          v-model="correctionPaymentStatus"
          :options="[
            { value: 'paid', label: '已付款' },
            { value: 'unpaid', label: '未付款' },
            { value: 'partially_paid', label: '部分付款' },
            { value: 'unknown', label: '付款状态待核对' }
          ]"
        />
      </label>
      <label class="field">
        <span>已付金额</span>
        <JgMoneyInput
          v-model="correctionPaidAmount"
          unit="yuan"
          placeholder="付款状态待核对时留空"
        />
      </label>
      <label class="field">
        <span>付款公司/来源</span>
        <t-input v-model="correctionPayer" placeholder="可留空，来源待核对" />
      </label>
      <label class="field">
        <span>成本承担公司</span>
        <t-input v-model="correctionCompany" :disabled="scopeKind === 'company'" />
      </label>
      <label class="field">
        <span>收款方</span>
        <t-input v-model="correctionPayee" />
      </label>
      <label class="field">
        <span>依据说明</span>
        <t-textarea v-model="correctionSource" />
      </label>
    </t-dialog>

    <t-dialog attach="body" v-model:visible="verifyDialog" header="核实历史费用行" :confirm-btn="{ loading: actionLoading }" @confirm="submitVerify">
      <t-alert v-if="verifyError" theme="error" :message="verifyError" />
      <p v-if="verifyTarget" class="helper-text">
        第 {{ verifyTarget.rowNo }} 行 {{ verifyTarget.businessRef }}：{{ verifyTarget.values.purpose }}
      </p>
      <label
        v-if="scopeKind === 'company'"
        class="field"
      >
        <span>补充依据</span>
        <t-textarea v-model="verifySource" />
      </label>
      <label class="field">
        <span>核实结论</span>
        <t-select
          v-model="verifyOutcome"
          :options="outcomeOptions"
        />
      </label>
      <label class="field">
        <span>核实说明</span>
        <t-textarea
          v-model="verifyNote"
          placeholder="待核对原因、未发生说明或补充资料"
        />
      </label>
      <p class="helper-text">
        标记未发生会把金额按 0 保存，原行与核实历史仍保留。
      </p>
    </t-dialog>

    <SensitiveActionDialog
      :model-value="historyActionMode === 'confirm'"
      title="确认完成历史费用主管复核"
      description="确认复核后将记录本次主管复核结论并放行后续入账流程，请填写复核说明。"
      :facts="historyActionFacts"
      confirm-text="确认主管复核"
      confirm-theme="primary"
      require-reason
      reason-label="复核说明"
      :loading="actionLoading"
      :error="historyActionError"
      @update:model-value="(visible) => { if (!visible) closeHistoryActionDialog(); }"
      @cancel="closeHistoryActionDialog"
      @confirm="submitConfirm"
    />

    <SensitiveActionDialog
      :model-value="historyActionMode === 'activate'"
      title="确认将已核实历史费用正式入账"
      description="确认入账后，当前批次全部已核实行将正式计入项目/公司历史成本台账（待核对行保持原状）。请输入当前登录密码确认。"
      :facts="historyActionFacts"
      confirm-text="确认入账已核实行"
      confirm-theme="primary"
      require-password
      :loading="actionLoading"
      :error="historyActionError"
      @update:model-value="(visible) => { if (!visible) closeHistoryActionDialog(); }"
      @cancel="closeHistoryActionDialog"
      @confirm="submitActivate"
    />

    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialogVisible"
      title="撤回公司历史费用批次"
      :facts="withdrawDialogFacts"
      extra-hint="撤回后批次将回到草稿状态，您可继续编辑费用行明细并重新提交复核，或放弃本批次。"
      :loading="actionLoading"
      :error="withdrawDialogError"
      confirm-text="确认撤回"
      cancel-text="继续等待复核"
      @confirm="submitWithdraw"
    />

    <t-dialog
      attach="body"
      v-model:visible="draftEditDialogVisible"
      header="编辑历史费用草稿行"
      :confirm-btn="{ loading: actionLoading }"
      @confirm="submitDraftRowEdit"
    >
      <t-alert v-if="draftEditError" theme="error" :message="draftEditError" />
      <p v-if="draftEditTarget" class="helper-text">
        第 {{ draftEditTarget.rowNo }} 行 {{ draftEditTarget.businessRef }}
      </p>
      <label class="field">
        <span>金额（元）</span>
        <JgMoneyInput
          v-model="draftEditAmount"
          unit="yuan"
          placeholder="例如 700.00"
        />
      </label>
      <label class="field">
        <span>付款情况</span>
        <t-select
          v-model="draftEditPaymentStatus"
          :options="[
            { value: 'paid', label: '已付款' },
            { value: 'unpaid', label: '未付款' },
            { value: 'partially_paid', label: '部分付款' },
            { value: 'unknown', label: '付款状态待核对' }
          ]"
        />
      </label>
      <label class="field">
        <span>已付金额（元）</span>
        <JgMoneyInput
          v-model="draftEditPaidAmount"
          unit="yuan"
          placeholder="付款状态待核对时留空"
        />
      </label>
      <label class="field">
        <span>收款方</span>
        <t-input v-model="draftEditPayee" />
      </label>
      <label class="field">
        <span>依据说明</span>
        <t-textarea v-model="draftEditSource" />
      </label>
    </t-dialog>
  </section>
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
.history-expense {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
}
.history-ledger-card :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}
.history-tabs-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: var(--jg-space-xs);
}
.history-tab {
  position: relative;
  height: 44px;
  padding-inline: var(--jg-space-sm);
  border-radius: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}
.history-tab.is-active {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
}
.history-tab.is-active::after {
  content: "";
  position: absolute;
  left: var(--jg-space-sm);
  right: var(--jg-space-sm);
  bottom: 0;
  height: 2px;
  background: var(--jg-color-brand);
}
.history-tab__count {
  margin-left: 4px;
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}
.history-rules-toggle {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.history-rules-toggle summary {
  cursor: pointer;
  user-select: none;
}
.history-rules-body {
  margin-top: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  display: grid;
  gap: var(--jg-space-xs);
}
.history-rules-body p {
  margin: 0;
}
.history-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
.scope-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-md);
  flex: 1 1 auto;
  min-width: 0;
}
.scope-select {
  width: min(300px, 100%);
}
.history-summary-hint {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.history-company-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-subtle);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.history-company-strip strong {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}
.history-sep {
  color: var(--jg-color-border-strong);
}
.history-pane { min-width: 0; }
.history-form-pane { padding: var(--jg-space-lg); display: grid; gap: var(--jg-space-md); }
.history-import-inner {
  display: grid;
  gap: var(--jg-space-md);
  max-inline-size: var(--jg-layout-form-max-width);
}
.history-detail-head {
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  display: grid;
  gap: var(--jg-space-sm);
}
.history-detail-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
.batch-mobile-list {
  padding: var(--jg-space-sm);
}
.batch-mobile-list :deep(.business-mobile-cards) {
  display: grid;
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-md);
}
.form-actions {
  display: flex;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
  align-items: center;
}
.helper-text {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  margin: 0;
}
.summary {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: var(--jg-space-xs);
}
.summary div {
  background: var(--jg-color-bg-subtle);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow-wrap: anywhere;
}
.summary strong {
  font-variant-numeric: tabular-nums;
  font-size: var(--jg-font-size-body);
}
.summary span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}
.note {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  margin-top: var(--jg-space-xs);
}
.precheck {
  display: grid;
  gap: var(--jg-space-sm);
}
@container jg-page (max-width: 960px) {
  .summary { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container jg-page (max-width: 620px) {
  .scope-select { width: 100%; }
  .summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .history-form-pane,
  .history-detail-head { padding: var(--jg-space-md); }
}
@media (max-width: 767px) {
  .scope-select { width: 100%; }
  .summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .history-form-pane,
  .history-detail-head { padding: var(--jg-space-md); }
}
</style>
