<script setup lang="ts">
import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import ApprovalSelfReviewFields from "../../components/ApprovalSelfReviewFields.vue";
import { buildApprovalSelfReviewPayload } from "../../components/approval-self-review.config";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { useRoute, useRouter } from "vue-router";
import { type TableSort } from "tdesign-vue-next";
import { toastSuccess } from "../../lib/feedback-toast";

import {
  confirmFundExecutionCase,
  createFundExecutionCase,
  createFundExecutionReversal,
  deleteFundExecutionDraft,
  fetchFundExecutionCapabilities,
  fetchFundExecutionCaseActions,
  fetchFundExecutionCaseDetail,
  fetchFundExecutionCaseOptions,
  fetchFundExecutionCases,
  fetchFundExecutionObservationOptions,
  fetchFundExecutionReversalOptions,
  returnFundExecutionCase,
  reviewFundExecutionCase,
  submitFundExecutionCase,
  updateFundExecutionCase,
  updateFundExecutionReversalReason,
  withdrawFundExecutionCase,
  type FundExecutionCaseActionKey,
  type FundExecutionCaseListItem,
  type FundExecutionEntrySnapshot,
  type FundExecutionClassificationPlan,
  type FundExecutionObservationOption,
  type FundExecutionReversalOption
} from "../../api/fund-execution.api";
import { formatUnknownApiError } from "../../api/error-message";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgFullscreenActionPage from "../../components/JgFullscreenActionPage.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import {
  appendUpcomingTurnMobileText,
  hasUpcomingApprovalTurn
} from "../../components/jg-pending-handler.helpers";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import FundExecutionSubmissionHistory from "./components/FundExecutionSubmissionHistory.vue";
import { resolveBusinessRecordRoute } from "../../lib/business-record-route";
import { formatBeijingDate } from "../../lib/date-display";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  sanitizeLedgerDisplayText
} from "../../lib/ledger-plain-text";
import { centsTextToYuanText } from "../../lib/money";
import {
  clearRouteQueryKeys,
  isSafeInternalHref,
  readSingleRouteQuery
} from "../../lib/new-tab-navigation";
import { FUND_EXECUTION_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";

function resolveOptionalAuthUserId(): string | null {
  if (!getActiveStoreRegistry()) return null;
  try {
    return useAuthStore().user?.id ?? null;
  } catch {
    return null;
  }
}

function resolveOptionalGlobalRoleKeys(): string[] {
  if (!getActiveStoreRegistry()) return [];
  try {
    return useAuthStore().user?.globalRoleKeys ?? [];
  } catch {
    return [];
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
import {
  FUND_EXECUTION_AXIS_LABELS,
  FUND_EXECUTION_DIRECTION_OPTIONS,
  caseAllowsClassification,
  createFundExecutionIdempotencyLease,
  flattenClassificationPlan,
  isFundExecutionInflow,
  matchesFundExecutionDirection,
  selectedClassificationPlan,
  selectionIsExpired,
  type FundExecutionDirectionFilter
} from "./fund-execution.state";

type CreateMode = "quarantine" | "reversal";
type PendingAction = Exclude<FundExecutionCaseActionKey, "update_case"> | "return_to_previous";

const route = useRoute();
const router = useRouter();
const routeRecordId = computed(() => readSingleRouteQuery(route.query, "recordId"));
const loading = ref(false);
const submitting = ref(false);
const optionLoading = ref(false);
const errorMessage = ref("");
const cases = ref<FundExecutionCaseListItem[]>([]);
const canCreateExecution = ref(false);
const FUND_EXECUTION_CAPABILITY_PROBE_ROLE_KEYS: readonly string[] = Array.from(
  new Set<string>([...FUND_EXECUTION_READ_ROLE_KEYS, "general_manager", "deputy_general_manager"])
);
const canManageFundExecution = computed(() =>
  resolveOptionalGlobalRoleKeys().some((role) =>
    FUND_EXECUTION_CAPABILITY_PROBE_ROLE_KEYS.includes(role)
  )
);
const observationOptions = ref<FundExecutionObservationOption[]>([]);
const reversalObservations = ref<FundExecutionObservationOption[]>([]);
const reversalOptions = ref<FundExecutionReversalOption[]>([]);
const selectedCase = ref<FundExecutionCaseListItem | null>(null);
const selectedEntrySnapshots = ref<FundExecutionEntrySnapshot[]>([]);
const caseDrawerVisible = ref(false);
const classificationPlans = ref<FundExecutionClassificationPlan[]>([]);
const selectedPlanIndex = ref("");
const draftReason = ref("");
const approvalComment = ref("");
const actionDialogVisible = ref(false);
const pendingAction = ref<PendingAction | null>(null);
const pendingActionCase = ref<FundExecutionCaseListItem | null>(null);
const selectedCaseCanReturnToPrevious = ref(false);
const selfReviewReason = ref("");
const confirmationPassword = ref("");
const requiresSelfReviewConfirmation = computed(() => {
  const key = pendingAction.value === "return_to_previous" ? "return_approval" : pendingAction.value;
  return pendingActionCase.value?.actions.some(action => action.key === key && action.enabled && action.requiresSelfReviewConfirmation) ?? false;
});
watch(actionDialogVisible, visible => { if (!visible) { selfReviewReason.value = ""; confirmationPassword.value = ""; } });
function selfReviewPayload(required: boolean) {
  return buildApprovalSelfReviewPayload(required, { selfReviewReason: selfReviewReason.value, confirmationPassword: confirmationPassword.value });
}
const pendingApprovalComment = ref("");
const actionError = ref("");
const idempotencyLease = createFundExecutionIdempotencyLease();

const createForm = reactive({
  mode: "quarantine" as CreateMode,
  observationSelectionRef: "",
  targetSelectionRef: "",
  reason: ""
});
const fundExecutionLeaveGuard = useUnsavedChangesGuard({
  isDirty: computed(
    () =>
      Boolean(
        (createDrawerVisible.value &&
          (createForm.observationSelectionRef || createForm.targetSelectionRef || createForm.reason.trim())) ||
        (caseDrawerVisible.value && (draftReason.value.trim() || approvalComment.value.trim()))
      )
  ),
  message: "当前银行流水认领单表单有尚未提交的内容，离开后已填写的信息将丢失，确定要离开吗？"
});

const DEFAULT_EXECUTION_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const EXECUTION_COLUMNS: JgLedgerColumnDefinition<FundExecutionCaseListItem>[] = [
  { key: "caseLabel", label: "业务案件", required: true, defaultWidth: 210, cellRole: "full-name" },
  { key: "projectName", label: "所属项目", defaultWidth: 190, cellRole: "full-name" },
  { key: "counterpartyName", label: "对手方", defaultWidth: 170, cellRole: "full-name" },
  { key: "observationSummary", label: "已核验银行流水", defaultWidth: 260, cellRole: "summary", sortable: true },
  { key: "amountCents", label: "金额（元）", defaultWidth: 150, cellRole: "money", align: "right", sortable: true },
  { key: "reason", label: "业务摘要 / 办理原因", defaultWidth: 240, cellRole: "summary" },
  { key: "classificationSummary", label: "资金分类明细", defaultWidth: 250, cellRole: "summary" },
  { key: "handlerName", label: "经办人", defaultWidth: 120, cellRole: "short" },
  { key: "status", label: "状态", defaultWidth: 110, cellRole: "short" },
  { key: "currentHandler", label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, defaultWidth: 160, cellRole: "short" },
  { key: "createdAt", label: "提交时间", defaultWidth: 165, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 175, cellRole: "actions", resizable: false }
];

const tablePrefs = useTablePreferences<FundExecutionCaseListItem>({
  pageId: "fund-execution-ledger",
  schemaVersion: 3,
  userId: () => resolveOptionalAuthUserId(),
  columns: EXECUTION_COLUMNS,
  defaultSort: DEFAULT_EXECUTION_SORT
});

let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_EXECUTION_SORT };

function handleSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextDefaultDescSort(
    parseTableSortContext(context),
    lastEffectiveSort,
    DEFAULT_EXECUTION_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_EXECUTION_SORT };
}

function handleResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_EXECUTION_SORT };
}

watch(tablePrefs.storageKey, () => {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_EXECUTION_SORT };
});

function safeTargetPath(row: FundExecutionCaseListItem): string | null {
  const path = typeof row.targetPath === "string" ? row.targetPath.trim() : "";
  return path && isSafeInternalHref(path) ? path : null;
}

function executionSummaryText(row: FundExecutionCaseListItem): string {
  const summary = row.summary?.trim() || "";
  const reason = row.reason?.trim() || "";
  if (summary && reason && summary !== reason) {
    return `${summary}（${reason}）`;
  }
  return summary || reason || "—";
}

function classificationDisplayText(row: FundExecutionCaseListItem): string {
  if (row.executionKind === "reversal") {
    return row.classificationDetail?.trim() || "沿用原执行的逐轴分类";
  }
  return row.classificationDetail?.trim() || row.classificationSummary?.trim() || "待选择正式分类方案";
}

function submittedAtValue(row: FundExecutionCaseListItem): string {
  return row.createdAt || row.updatedAt;
}

type ExecutionStatusTab = "all" | "draft" | "submitted" | "confirmed";
const activeStatusTab = ref<ExecutionStatusTab>("all");
const keyword = ref("");
const projectIdFilter = ref(
  readSingleRouteQuery(route.query, "projectId") || readSingleRouteQuery(route.query, "project")
);
const directionFilter = ref<FundExecutionDirectionFilter>("");
const dateFrom = ref("");
const dateTo = ref("");
const directionOptions = FUND_EXECUTION_DIRECTION_OPTIONS;

const createModeOptions = [
  { label: "初始待分类", value: "quarantine" },
  { label: "反向执行", value: "reversal" }
];
const currentObservations = computed(() => createForm.mode === "reversal" ? reversalObservations.value : observationOptions.value);
const observationSelectOptions = computed(() =>
  currentObservations.value.map((option) => ({
    value: option.selectionRef,
    label: option.summary,
    disabled: selectionIsExpired(option.expiresAt)
  }))
);
const reversalSelectOptions = computed(() =>
  reversalOptions.value.map((option) => ({
    value: option.targetSelectionRef,
    label: option.summary,
    disabled: selectionIsExpired(option.expiresAt)
  }))
);
const selectedPlan = computed(() =>
  selectedClassificationPlan(classificationPlans.value, selectedPlanIndex.value)
);
const caseSummary = computed(() => ({
  total: cases.value.length,
  draft: cases.value.filter(({ status }) => status === "draft").length,
  submitted: cases.value.filter(({ status }) => status === "submitted").length,
  confirmed: cases.value.filter(({ status }) => status === "confirmed").length
}));
const statusTabs = computed(() => [
  { value: "all", label: "全部", count: caseSummary.value.total },
  { value: "draft", label: "可修改草稿", count: caseSummary.value.draft },
  { value: "submitted", label: "审批中", count: caseSummary.value.submitted },
  { value: "confirmed", label: "已确认", count: caseSummary.value.confirmed }
]);
const filteredCases = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  const pid = projectIdFilter.value.trim();
  const matched = cases.value.filter((row) => {
    if (activeStatusTab.value !== "all" && row.status !== activeStatusTab.value) {
      return false;
    }
    if (pid) {
      const matchesProjectId =
        Boolean(row.projectIds?.includes(pid)) ||
        Boolean(row.targetPath?.includes(pid)) ||
        row.projectName === pid;
      if (!matchesProjectId) return false;
    }
    if (directionFilter.value && !matchesFundExecutionDirection(row, directionFilter.value)) {
      return false;
    }
    const occurredDate = row.occurredAt ? formatBeijingDate(row.occurredAt, "") : "";
    if (dateFrom.value && occurredDate && occurredDate < dateFrom.value) {
      return false;
    }
    if (dateTo.value && occurredDate && occurredDate > dateTo.value) {
      return false;
    }
    if (!kw) return true;
    const haystack = [
      row.caseLabel,
      row.summary ?? "",
      row.projectName ?? "",
      row.counterpartyName ?? "",
      row.handlerName ?? "",
      row.observationSummary,
      row.reason ?? "",
      row.classificationDetail ?? "",
      row.classificationSummary ?? "",
      row.directionLabel,
      row.statusLabel
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(kw);
  });

  const activeSort = tablePrefs.sort.value ?? DEFAULT_EXECUTION_SORT;
  const factor = activeSort.direction === "asc" ? 1 : -1;
  return [...matched].sort((left, right) => {
    if (activeSort.key === "amountCents") {
      return compareBigIntCents(left.amountCents, right.amountCents) * factor;
    }
    if (activeSort.key === "observationSummary") {
      return compareIsoTimestamp(left.occurredAt, right.occurredAt) * factor;
    }
    return compareIsoTimestamp(submittedAtValue(left), submittedAtValue(right)) * factor;
  });
});
const hasActiveFilters = computed(
  () =>
    Boolean(keyword.value.trim()) ||
    Boolean(projectIdFilter.value.trim()) ||
    Boolean(directionFilter.value) ||
    Boolean(dateFrom.value) ||
    Boolean(dateTo.value)
);
const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (projectIdFilter.value.trim()) {
    const pid = projectIdFilter.value.trim();
    const matched = cases.value.find(
      (row) => row.projectIds?.includes(pid) || row.targetPath?.includes(pid)
    );
    chips.push({
      key: "projectId",
      label: "项目",
      valueLabel: matched?.projectName?.trim() || "已选项目"
    });
  }
  if (directionFilter.value) {
    chips.push({ key: "direction", label: "方向", valueLabel: directionFilter.value });
  }
  if (dateFrom.value) {
    chips.push({ key: "dateFrom", label: "开始日期", valueLabel: dateFrom.value });
  }
  if (dateTo.value) {
    chips.push({ key: "dateTo", label: "结束日期", valueLabel: dateTo.value });
  }
  return chips;
});
const ledgerCountText = computed(() =>
  hasActiveFilters.value || activeStatusTab.value !== "all"
    ? `匹配 ${filteredCases.value.length} / ${cases.value.length} 条案件`
    : `共 ${cases.value.length} 条案件`
);
function clearProjectIdQueryFilter() {
  projectIdFilter.value = "";
  if (
    (readSingleRouteQuery(route.query, "projectId") || readSingleRouteQuery(route.query, "project")) &&
    typeof router.replace === "function"
  ) {
    clearRouteQueryKeys(router, route, ["projectId", "project"]);
  }
}
function resetFilters() {
  keyword.value = "";
  clearProjectIdQueryFilter();
  directionFilter.value = "";
  dateFrom.value = "";
  dateTo.value = "";
}
function removeFilterChip(key: string) {
  if (key === "projectId") clearProjectIdQueryFilter();
  if (key === "direction") directionFilter.value = "";
  if (key === "dateFrom") dateFrom.value = "";
  if (key === "dateTo") dateTo.value = "";
}
watch(
  () => [route.query.projectId, route.query.project] as const,
  () => {
    const nextProject =
      readSingleRouteQuery(route.query, "projectId") || readSingleRouteQuery(route.query, "project");
    if (nextProject !== projectIdFilter.value) {
      projectIdFilter.value = nextProject;
    }
  }
);
const primaryDetailAction = computed<PendingAction | null>(() => {
  const row = selectedCase.value;
  if (!row) return null;
  if (actionEnabled(row, "confirm_case")) return "confirm_case";
  if (actionEnabled(row, "approve")) return "approve";
  if (actionEnabled(row, "submit_case")) return "submit_case";
  return null;
});
const selectedCaseCanClassify = computed(() =>
  selectedCase.value ? caseAllowsClassification(selectedCase.value) : false
);
const selectedCaseCanEditReversalReason = computed(() => {
  const row = selectedCase.value;
  return Boolean(
    row &&
      row.executionKind === "reversal" &&
      actionEnabled(row, "update_case")
  );
});
const pendingActionConfig = computed(() => {
  switch (pendingAction.value) {
    case "submit_case":
      return {
        title: "确认提交银行流水认领单？",
        description: "提交后当前草稿与逐轴分类将被冻结并进入审批。",
        confirmText: "确认提交",
        requireReason: false,
        confirmTheme: "primary" as const
      };
    case "return_case":
      return {
        title: "确认生成退回修改稿？",
        description: "当前已提交案件保持冻结，系统将追加一个沿用同一执行事实的修改稿。",
        confirmText: "确认退回",
        requireReason: true,
        confirmTheme: "danger" as const
      };
    case "confirm_case":
      return {
        title: "确认进入正式账？",
        description: "确认后将按已审批的分类方案正式入账，入账后不可直接修改。",
        confirmText: "确认入账",
        requireReason: false,
        confirmTheme: "primary" as const
      };
    case "approve":
      return {
        title: "确认通过当前审批？",
        description: "系统将记录当前审批动作；最终确认仍由具有相应职责的人员另行完成。",
        confirmText: "审批通过",
        requireReason: false,
        confirmTheme: "primary" as const
      };
    case "return_to_previous":
      return {
        title: "确认退回上一审批节点重审？",
        description: "退回后将交由上一审批节点重新核对审批，不退回草稿。",
        confirmText: "退回上一节点",
        requireReason: true,
        confirmTheme: "danger" as const
      };
    default:
      return {
        title: "确认退回审批？",
        description: "当前提交稿保持冻结，申请人需根据退回原因继续办理。",
        confirmText: "退回申请人",
        requireReason: true,
        confirmTheme: "danger" as const
      };
  }
});

onMounted(() => void loadWorkbench());

async function loadWorkbench() {
  loading.value = true;
  errorMessage.value = "";
  try {
    if (canManageFundExecution.value) {
      const [caseRows, capability] = await Promise.all([
        fetchFundExecutionCases(),
        fetchFundExecutionCapabilities()
      ]);
      const canCreateAny = Boolean(capability.createCase || capability.createReversal);
      const [observations, reversalBankOptions, reversals] = canCreateAny
        ? await Promise.all([
            capability.createCase
              ? fetchFundExecutionObservationOptions("fund_execution_case")
              : Promise.resolve([]),
            capability.createReversal
              ? fetchFundExecutionObservationOptions("fund_execution_reversal")
              : Promise.resolve([]),
            capability.createReversal
              ? fetchFundExecutionReversalOptions()
              : Promise.resolve([])
          ])
        : [[], [], []];
      cases.value = caseRows;
      canCreateExecution.value = canCreateAny;
      observationOptions.value = observations;
      reversalObservations.value = reversalBankOptions;
      reversalOptions.value = reversals;
      refreshSelectedCase(caseRows);
      syncRecordIdFromRoute(caseRows);
      return;
    }
    const caseRows = await fetchFundExecutionCases();
    cases.value = caseRows;
    canCreateExecution.value = false;
    observationOptions.value = [];
    reversalObservations.value = [];
    reversalOptions.value = [];
    refreshSelectedCase(caseRows);
    syncRecordIdFromRoute(caseRows);
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "加载资金执行工作台失败");
  } finally {
    loading.value = false;
  }
}

function refreshSelectedCase(rows: FundExecutionCaseListItem[]) {
  const current = selectedCase.value;
  if (!current) return;
  const refreshed = rows.find(({ caseRef }) => caseRef === current.caseRef);
  if (!refreshed) {
    closeCaseDrawer();
    return;
  }
  selectedCase.value = refreshed;
  draftReason.value = refreshed.reason;
}

function changeCreateMode() {
  createForm.observationSelectionRef = "";
  createForm.targetSelectionRef = "";
  errorMessage.value = "";
}

async function submitCreate() {
  if (submitting.value) return;
  const observation = currentObservations.value.find(
    ({ selectionRef }) => selectionRef === createForm.observationSelectionRef
  );
  if (
    !observation?.selectionRef ||
    selectionIsExpired(observation.expiresAt)
  ) {
    errorMessage.value = "请选择仍在有效期内的银行流水候选";
    return;
  }
  const reason = createForm.reason.trim();
  if (!reason) {
    errorMessage.value = "请填写本次资金执行的业务原因";
    return;
  }
  submitting.value = true;
  errorMessage.value = "";
  try {
    if (createForm.mode === "reversal") {
      const target = reversalOptions.value.find(
        ({ targetSelectionRef }) => targetSelectionRef === createForm.targetSelectionRef
      );
      if (
        !target?.targetSelectionRef ||
        selectionIsExpired(target.expiresAt)
      ) {
        throw new Error("请选择仍可反向执行的原业务事项");
      }
      const command = "create-reversal";
      const payload = {
        targetSelectionRef: target.targetSelectionRef,
        observationSelectionRef: observation.selectionRef,
        reason
      };
      await createFundExecutionReversalWithCapability({
        ...payload,
        idempotencyKey: idempotencyLease.acquire(command, payload)
      });
      idempotencyLease.complete(command, payload);
      toastSuccess("反向流水认领单已创建，原分类已由系统沿用");
    } else {
      const command = "create-case";
      const payload = {
        observationSelectionRef: observation.selectionRef,
        reason
      };
      await createFundExecutionCaseWithCapability({
        ...payload,
        idempotencyKey: idempotencyLease.acquire(command, payload)
      });
      idempotencyLease.complete(command, payload);
      toastSuccess("待分类流水认领单已创建");
    }
    fundExecutionLeaveGuard.markSubmitted();
    clearCreateForm();
    createDrawerVisible.value = false;
    fundExecutionLeaveGuard.resetSubmitted();
    await loadWorkbench();
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "创建银行流水认领单失败");
  } finally {
    submitting.value = false;
  }
}

async function deleteFundExecutionDraftWithCapability(row: FundExecutionCaseListItem) {
  const capability = await fetchFundExecutionCapabilities();
  const operationAllowed = capability.createCase;
  if (!operationAllowed) throw new Error("系统已撤销银行流水认领草稿删除权限");
  return deleteFundExecutionDraft(row.caseRef, row.revision);
}

async function handleDeleteDraft(row: FundExecutionCaseListItem) {
  if (submitting.value) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    await deleteFundExecutionDraftWithCapability(row);
    if (selectedCase.value?.caseRef === row.caseRef) {
      closeCaseDrawer();
    }
    await loadWorkbench();
    toastSuccess("未提交草稿已删除");
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "删除银行流水认领草稿失败");
  } finally {
    submitting.value = false;
  }
}

function clearCreateForm() {
  createForm.observationSelectionRef = "";
  createForm.targetSelectionRef = "";
  createForm.reason = "";
}

async function openCase(row: FundExecutionCaseListItem) {
  selectedCase.value = row;
  selectedCaseCanReturnToPrevious.value = false;
  draftReason.value = row.reason;
  approvalComment.value = "";
  classificationPlans.value = [];
  selectedPlanIndex.value = "";
  caseDrawerVisible.value = true;
  try {
    selectedEntrySnapshots.value = (await fetchFundExecutionCaseDetail(row.caseRef)).entrySnapshots;
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "加载资金执行提交记录失败");
  }
  if (!caseAllowsClassification(row)) return;
  optionLoading.value = true;
  try {
    classificationPlans.value = await fetchFundExecutionCaseOptions(row.caseRef);
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "加载逐轴分类选项失败");
  } finally {
    optionLoading.value = false;
  }
}

function syncRecordIdFromRoute(rows: FundExecutionCaseListItem[] = cases.value) {
  const targetRecordId = routeRecordId.value;
  if (!targetRecordId) return;
  if (caseDrawerVisible.value && selectedCase.value?.caseRef === targetRecordId) return;
  const matched = rows.find((item) => item.caseRef === targetRecordId);
  if (matched) {
    void openCase(matched);
  }
}

watch(routeRecordId, async (nextRecordId) => {
  if (!nextRecordId) return;
  actionDialogVisible.value = false;
  pendingAction.value = null;
  pendingActionCase.value = null;
  pendingApprovalComment.value = "";
  actionError.value = "";
  selfReviewReason.value = "";
  confirmationPassword.value = "";
  const matched = cases.value.find((item) => item.caseRef === nextRecordId);
  if (matched) {
    if (!(caseDrawerVisible.value && selectedCase.value?.caseRef === nextRecordId)) {
      await openCase(matched);
    }
    return;
  }
  await loadWorkbench();
  syncRecordIdFromRoute();
});

function closeCaseDrawer() {
  caseDrawerVisible.value = false;
  selectedCase.value = null;
  selectedCaseCanReturnToPrevious.value = false;
  selectedEntrySnapshots.value = [];
  classificationPlans.value = [];
  selectedPlanIndex.value = "";
  draftReason.value = "";
  approvalComment.value = "";
  clearRouteQueryKeys(router, route, ["recordId"]);
}

async function saveClassification() {
  const row = selectedCase.value;
  const plan = selectedPlan.value;
  if (!row || !selectedCaseCanClassify.value || !plan) {
    errorMessage.value = "请选择一套仍有效的完整资金分类方案";
    return;
  }
  if (selectionIsExpired(plan.expiresAt)) {
    errorMessage.value = "逐轴分类选项已过期，请刷新案件后重新选择";
    return;
  }
  const reason = draftReason.value.trim();
  if (!reason) {
    errorMessage.value = "请填写资金执行原因";
    return;
  }
  submitting.value = true;
  errorMessage.value = "";
  try {
    const command = `update-classification:${row.caseRef}`;
    const payload = {
      expectedRevision: row.revision,
      reason,
      selections: flattenClassificationPlan(plan)
    };
    await updateFundExecutionCaseWithCapability(row.caseRef, {
      ...payload,
      idempotencyKey: idempotencyLease.acquire(command, payload)
    });
    idempotencyLease.complete(command, payload);
    toastSuccess("逐轴分类修改稿已保存");
    closeCaseDrawer();
    await loadWorkbench();
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "保存逐轴分类失败");
  } finally {
    submitting.value = false;
  }
}

async function saveReversalReason() {
  const row = selectedCase.value;
  if (!row || !selectedCaseCanEditReversalReason.value) {
    errorMessage.value = "当前反向执行案件不可修改";
    return;
  }
  const reason = draftReason.value.trim();
  if (!reason) {
    errorMessage.value = "请填写反向资金执行原因";
    return;
  }
  submitting.value = true;
  errorMessage.value = "";
  try {
    const command = `update-reversal-reason:${row.caseRef}`;
    const payload = {
      expectedRevision: row.revision,
      reason
    };
    await updateFundExecutionReversalReasonWithCapability(row.caseRef, {
      ...payload,
      idempotencyKey: idempotencyLease.acquire(command, payload)
    });
    idempotencyLease.complete(command, payload);
    toastSuccess("反向资金执行原因已保存");
    closeCaseDrawer();
    await loadWorkbench();
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "保存反向资金执行原因失败");
  } finally {
    submitting.value = false;
  }
}

function actionEnabled(row: FundExecutionCaseListItem, key: FundExecutionCaseActionKey) {
  return row.actions.some((action) => action.key === key && action.enabled);
}

function canWithdrawCase(row: FundExecutionCaseListItem | null | undefined): boolean {
  if (!row) return false;
  return row.canWithdrawApproval === true || actionEnabled(row, "withdraw_case");
}

const withdrawTargetCase = ref<FundExecutionCaseListItem | null>(null);
const withdrawError = ref("");
const withdrawDialogFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = withdrawTargetCase.value;
  if (!row) return [];
  return [
    { label: "业务案件", value: row.caseLabel },
    { label: "流水摘要", value: row.observationSummary },
    { label: "金额", value: amountText(row.amountCents), emphasis: true }
  ];
});

function openWithdrawDialog(row: FundExecutionCaseListItem) {
  if (!canWithdrawCase(row) || submitting.value) return;
  withdrawError.value = "";
  withdrawTargetCase.value = row;
}

function closeWithdrawDialog() {
  if (submitting.value) return;
  withdrawTargetCase.value = null;
  withdrawError.value = "";
}

async function confirmWithdrawCase(reason: string) {
  const target = withdrawTargetCase.value;
  if (!target || submitting.value) return;
  submitting.value = true;
  withdrawError.value = "";
  try {
    const command = `withdraw-case:${target.caseRef}:${target.revision}`;
    const payload = {
      expectedRevision: target.revision,
      ...(reason ? { reason } : {})
    };
    await withdrawFundExecutionCaseWithCapability(target.caseRef, {
      ...payload,
      idempotencyKey: idempotencyLease.acquire(command, payload)
    });
    idempotencyLease.complete(command, payload);
    const withdrawnCaseRef = target.caseRef;
    withdrawTargetCase.value = null;
    toastSuccess("审批已撤回，单据已回到草稿状态，可直接修改后重新提交");
    await loadWorkbench();
    if (caseDrawerVisible.value && selectedCase.value?.caseRef === withdrawnCaseRef) {
      const refreshed = cases.value.find((item) => item.caseRef === withdrawnCaseRef);
      if (refreshed) {
        await openCase(refreshed);
      }
    }
  } catch (error) {
    withdrawError.value = formatUnknownApiError(error, "撤回资金执行审批失败");
  } finally {
    submitting.value = false;
  }
}

async function withdrawFundExecutionCaseWithCapability(
  caseRef: string,
  input: Parameters<typeof withdrawFundExecutionCase>[1]
) {
  const freshCase = await fetchFundExecutionCaseActions(caseRef);
  const operationAllowed = freshCase.actions.some(
    (action) => action.key === "withdraw_case" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前案件审批已不可撤回，请刷新列表");
  return withdrawFundExecutionCase(caseRef, input);
}

async function createFundExecutionCaseWithCapability(
  input: Parameters<typeof createFundExecutionCase>[0]
) {
  const capability = await fetchFundExecutionCapabilities();
  const operationAllowed = capability.createCase;
  if (!operationAllowed) throw new Error("系统已撤销银行流水认领单创建权限");
  return createFundExecutionCase(input);
}

async function createFundExecutionReversalWithCapability(
  input: Parameters<typeof createFundExecutionReversal>[0]
) {
  const capability = await fetchFundExecutionCapabilities();
  const operationAllowed = capability.createReversal;
  if (!operationAllowed) throw new Error("系统已撤销反向流水认领单创建权限");
  return createFundExecutionReversal(input);
}

async function updateFundExecutionCaseWithCapability(
  caseRef: string,
  input: Parameters<typeof updateFundExecutionCase>[1]
) {
  const freshCase = await fetchFundExecutionCaseActions(caseRef);
  const operationAllowed = freshCase.actions.some(
    (action) => action.key === "update_case" && action.enabled
  );
  if (!operationAllowed) throw new Error("系统已撤销流水认领分类修改权限");
  return updateFundExecutionCase(caseRef, input);
}

async function updateFundExecutionReversalReasonWithCapability(
  caseRef: string,
  input: Parameters<typeof updateFundExecutionReversalReason>[1]
) {
  const freshCase = await fetchFundExecutionCaseActions(caseRef);
  const operationAllowed = freshCase.actions.some(
    (action) => action.key === "update_case" && action.enabled
  );
  if (!operationAllowed) throw new Error("系统已撤销反向认领修改权限");
  return updateFundExecutionReversalReason(caseRef, input);
}

async function submitFundExecutionCaseWithCapability(
  caseRef: string,
  input: Parameters<typeof submitFundExecutionCase>[1]
) {
  const freshCase = await fetchFundExecutionCaseActions(caseRef);
  const operationAllowed = freshCase.actions.some(
    (action) => action.key === "submit_case" && action.enabled
  );
  if (!operationAllowed) throw new Error("系统已撤销流水认领提交权限");
  return submitFundExecutionCase(caseRef, input);
}

async function returnFundExecutionCaseWithCapability(
  caseRef: string,
  input: Parameters<typeof returnFundExecutionCase>[1]
) {
  const freshCase = await fetchFundExecutionCaseActions(caseRef);
  const operationAllowed = freshCase.actions.some(
    (action) => action.key === "return_case" && action.enabled
  );
  if (!operationAllowed) throw new Error("系统已撤销流水认领退回权限");
  return returnFundExecutionCase(caseRef, input);
}

async function confirmFundExecutionCaseWithCapability(
  caseRef: string,
  input: Parameters<typeof confirmFundExecutionCase>[1]
) {
  const freshCase = await fetchFundExecutionCaseActions(caseRef);
  const operationAllowed = freshCase.actions.some(
    (action) => action.key === "confirm_case" && action.enabled
  );
  if (!operationAllowed) throw new Error("系统已撤销流水认领确认权限");
  return confirmFundExecutionCase(caseRef, input);
}

async function approveFundExecutionCaseWithCapability(
  caseRef: string,
  comment?: string
) {
  const freshCase = await fetchFundExecutionCaseActions(caseRef);
  const operationAllowed = freshCase.actions.some(
    (action) => action.key === "approve" && action.enabled
  );
  if (!operationAllowed) throw new Error("系统已撤销流水认领审批权限");
  const selfReview = selfReviewPayload(freshCase.actions.some(action => action.key === "approve" && !!action.requiresSelfReviewConfirmation));
  return reviewFundExecutionCase(caseRef, { action: "approve", comment, selfReviewReason: selfReview.selfReviewReason, confirmationPassword: selfReview.confirmationPassword });
}

async function returnFundExecutionApprovalWithCapability(
  caseRef: string,
  comment: string
) {
  const freshCase = await fetchFundExecutionCaseActions(caseRef);
  const operationAllowed = freshCase.actions.some(
    (action) => action.key === "return_approval" && action.enabled
  );
  if (!operationAllowed) throw new Error("系统已撤销流水认领审批退回权限");
  const selfReview = selfReviewPayload(freshCase.actions.some(action => action.key === "return_approval" && !!action.requiresSelfReviewConfirmation));
  return reviewFundExecutionCase(caseRef, {
    action: "return_to_applicant",
    selfReviewReason: selfReview.selfReviewReason, confirmationPassword: selfReview.confirmationPassword,
    comment
  });
}

async function returnFundExecutionToPreviousWithCapability(
  caseRef: string,
  comment: string
) {
  const freshCase = await fetchFundExecutionCaseActions(caseRef);
  const operationAllowed = freshCase.actions.some(
    (action) => action.key === "return_approval" && action.enabled
  );
  if (!operationAllowed) throw new Error("系统已撤销流水认领审批退回权限");
  const selfReview = selfReviewPayload(freshCase.actions.some(action => action.key === "return_approval" && !!action.requiresSelfReviewConfirmation));
  return reviewFundExecutionCase(caseRef, {
    action: "return_to_previous",
    selfReviewReason: selfReview.selfReviewReason, confirmationPassword: selfReview.confirmationPassword,
    comment
  });
}

function requestAction(action: PendingAction, row: FundExecutionCaseListItem) {
  const gateKey = action === "return_to_previous" ? "return_approval" : action;
  if (!actionEnabled(row, gateKey)) return;
  pendingAction.value = action;
  pendingActionCase.value = row;
  pendingApprovalComment.value = approvalComment.value.trim();
  actionError.value = "";
  actionDialogVisible.value = true;
}

async function executePendingAction(values: { reason: string; password: string }) {
  const action = pendingAction.value;
  const row = pendingActionCase.value;
  if (!action || !row || submitting.value) return;
  const gateKey = action === "return_to_previous" ? "return_approval" : action;
  if (!actionEnabled(row, gateKey)) return;
  const isReviewAction =
    action === "confirm_case" ||
    action === "approve" ||
    action === "return_case" ||
    action === "return_approval" ||
    action === "return_to_previous";
  const routeFullPathSnapshot = route.fullPath ?? "";
  submitting.value = true;
  actionError.value = "";
  try {
    if (action === "submit_case") {
      const command = `submit-case:${row.caseRef}`;
      const payload = { expectedRevision: row.revision };
      await submitFundExecutionCaseWithCapability(row.caseRef, {
        ...payload,
        idempotencyKey: idempotencyLease.acquire(command, payload)
      });
      idempotencyLease.complete(command, payload);
    }
    if (action === "return_case") {
      const command = `return-case:${row.caseRef}`;
      const payload = {
        expectedRevision: row.revision,
        reason: values.reason
      };
      await returnFundExecutionCaseWithCapability(row.caseRef, {
        ...payload,
        idempotencyKey: idempotencyLease.acquire(command, payload)
      });
      idempotencyLease.complete(command, payload);
    }
    if (action === "confirm_case") {
      const command = `confirm-case:${row.caseRef}`;
      const payload = { expectedRevision: row.revision };
      await confirmFundExecutionCaseWithCapability(row.caseRef, {
        ...payload,
        idempotencyKey: idempotencyLease.acquire(command, payload)
      });
      idempotencyLease.complete(command, payload);
    }
    if (action === "approve") {
      await approveFundExecutionCaseWithCapability(
        row.caseRef,
        pendingApprovalComment.value
      );
    }
    if (action === "return_approval") {
      await returnFundExecutionApprovalWithCapability(row.caseRef, values.reason);
    }
    if (action === "return_to_previous") {
      await returnFundExecutionToPreviousWithCapability(row.caseRef, values.reason);
    }
    actionDialogVisible.value = false;
    pendingAction.value = null;
    pendingActionCase.value = null;
    pendingApprovalComment.value = "";
    toastSuccess("银行流水认领单状态已更新");
    closeCaseDrawer();
    await loadWorkbench();
    if (isReviewAction && getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action,
          businessType: "fund_execution_case",
          businessId: row.caseRef,
          routeFullPath: routeFullPathSnapshot
        },
        { userId: resolveOptionalAuthUserId() }
      );
    }
  } catch (error) {
    if (isReviewAction && getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(error, {
        action,
        businessType: "fund_execution_case",
        businessId: row.caseRef,
        routeFullPath: routeFullPathSnapshot
      });
      if (stolen.handledAsStolen) {
        actionDialogVisible.value = false;
        pendingAction.value = null;
        pendingActionCase.value = null;
        actionError.value = "";
        return;
      }
    }
    actionError.value = formatUnknownApiError(error, "办理银行流水认领单失败");
  } finally {
    submitting.value = false;
  }
}

function amountText(amountCents: string) {
  try {
    return `¥${centsTextToYuanText(amountCents)}`;
  } catch {
    return "金额待核对";
  }
}

function dateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "时间待核对"
    : new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      }).format(date);
}

const createPurpose = ref<HTMLElement | null>(null);
const mobileCases = computed(() => filteredCases.value.map((row) => ({
  id: row.caseRef,
  title: row.caseLabel,
  meta: [row.projectName, row.counterpartyName, row.observationSummary].filter(Boolean).join(" · "),
  status: row.statusLabel,
  tone: statusTone(row),
  amount: `${isFundExecutionInflow(row) ? "+" : "-"}${amountText(row.amountCents)}`,
  facts: [
    { label: "流水方向", value: row.directionLabel },
    { label: "业务摘要", value: executionSummaryText(row) },
    ...(row.currentHandlerNames?.length || hasUpcomingApprovalTurn(row)
      ? [{
          label: LEDGER_PENDING_HANDLER_COLUMN_TITLE,
          value: appendUpcomingTurnMobileText(
            (row.currentHandlerNames ?? []).join(row.currentHandlerMode === "any" ? " / " : "、"),
            row
          )
        }]
      : []),
    { label: "经办人", value: row.handlerName?.trim() || "—" },
    { label: "发生时间", value: dateTime(row.occurredAt) },
    { label: "提交时间", value: dateTime(submittedAtValue(row)) },
    { label: "资金分类明细", value: classificationDisplayText(row) }
  ],
  nextAction: "查看案件",
  to: resolveBusinessRecordRoute("fund_execution", row.caseRef)
})));
function openMobileCase(caseRef: string) {
  const row = cases.value.find((item) => item.caseRef === caseRef);
  if (row) void openCase(row);
}

const isMobile = useCompactViewport();

const createDrawerVisible = ref(false);
function openCreateDrawer() {
  if (!canCreateExecution.value) return;
  createDrawerVisible.value = true;
}

function statusTone(row: FundExecutionCaseListItem) {
  if (row.status === "confirmed") return "success" as const;
  if (row.status === "submitted") return "warning" as const;
  return "default" as const;
}

function caseHasApprovalHistory(row: FundExecutionCaseListItem) {
  return row.status !== "draft" || Boolean(row.approvalStatusLabel);
}
</script>

<template>
  <JgWorkbenchShell
    class="fund-execution-workbench"
    title="银行流水认领"
    skeleton="ledger"
  >
    <template #actions>
      <t-button
        v-if="canCreateExecution"
        theme="primary"
        size="medium"
        @click="openCreateDrawer"
      >
        新建流水认领单
      </t-button>
    </template>

    <t-alert
      v-if="errorMessage && !createDrawerVisible && !caseDrawerVisible"
      theme="error"
      title="暂时无法办理"
      :message="errorMessage"
    />

    <JgLedgerCard
      v-model:active-tab="activeStatusTab"
      class="fund-execution-ledger"
      :tabs="statusTabs"
      title="流水认领台账"
      :count-text="ledgerCountText"
      table-width-mode="wide"
      aria-label="银行流水认领台账"
    >
      <template #toolbar>
        <JgFilterBar
          v-model:keyword="keyword"
          filter-mode="client-all"
          embedded
          keyword-placeholder="搜索案件 / 项目 / 对手方 / 经办人 / 银行流水 / 分类"
          keyword-aria-label="搜索银行流水认领案件"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-reset="true"
          :loading="loading"
          @reset="resetFilters"
          @remove-chip="removeFilterChip"
        >
          <template #primary>
            <div class="fund-execution-filter-field">
              <t-select
                v-model="directionFilter"
                :options="directionOptions"
                size="medium"
                aria-label="按流水方向筛选"
              />
            </div>
            <div class="fund-execution-filter-field">
              <t-date-picker
                v-model="dateFrom"
                clearable
                size="medium"
                placeholder="开始日期"
                aria-label="发生开始日期"
              />
            </div>
            <div class="fund-execution-filter-field">
              <t-date-picker
                v-model="dateTo"
                clearable
                size="medium"
                placeholder="结束日期"
                aria-label="发生结束日期"
              />
            </div>
          </template>
        </JgFilterBar>
      </template>

      <t-empty
        v-if="!loading && !errorMessage && filteredCases.length === 0"
        title="暂无银行流水认领单"
        :description="canCreateExecution ? '请从已核验且尚未认领的银行流水候选创建认领单，或调整筛选条件。' : '当前岗位为只读或审批查看，暂无可查阅的银行流水认领单。'"
      >
        <template
          v-if="canCreateExecution"
          #action
        >
          <t-button
            theme="primary"
            size="medium"
            @click="openCreateDrawer"
          >
            新建流水认领单
          </t-button>
        </template>
      </t-empty>

      <JgResultState
        v-else-if="loading || filteredCases.length > 0"
        :loading="loading"
        :has-results="filteredCases.length > 0"
        :error="''"
        empty-title="暂无银行流水认领单"
        :empty-description="canCreateExecution ? '请从已核验且尚未认领的银行流水候选创建认领单，或调整筛选条件。' : '当前岗位为只读或审批查看，暂无可查阅的银行流水认领单。'"
        @retry="loadWorkbench"
      >
        <div
          v-if="!isMobile"
          class="jg-desktop-record-list"
        >
          <JgLedgerTable
            row-key="caseRef"
            size="small"
            table-width-mode="wide"
            scroll-mode="viewport"
            :preferences="tablePrefs"
            :data="filteredCases"
            :loading="loading"
            @sort-change="handleSortChange"
            @reset-preferences="handleResetPreferences"
          >
            <template #caseLabel="{ row }">
              <div class="fund-execution-workbench__case-cell">
                <JgBusinessRecordLink
                  :new-tab="true"
                  business-type="fund_execution"
                  :record-id="row.caseRef"
                  :label="row.caseLabel"
                />
                <JgBusinessRecordLink
                  v-if="safeTargetPath(row)"
                  :new-tab="true"
                  :to="safeTargetPath(row)!"
                  label="关联原单"
                />
              </div>
            </template>
            <template #projectName="{ row }">
              {{ row.projectName?.trim() || "—" }}
            </template>
            <template #counterpartyName="{ row }">
              {{ row.counterpartyName?.trim() || "—" }}
            </template>
            <template #observationSummary="{ row }">
              <div class="fund-execution-workbench__observation">
                <JgLedgerSummaryCell :text="row.observationSummary || '—'" />
                <small>{{ row.directionLabel }} · {{ dateTime(row.occurredAt) }}</small>
              </div>
            </template>
            <template #amountCents="{ row }">
              <span
                :class="[
                  'jg-money',
                  isFundExecutionInflow(row) ? 'jg-money--inflow' : 'jg-money--outflow'
                ]"
              >{{ isFundExecutionInflow(row) ? "+" : "-" }}{{ amountText(row.amountCents) }}</span>
            </template>
            <template #reason="{ row }">
              <JgLedgerSummaryCell :text="executionSummaryText(row)" />
            </template>
            <template #classificationSummary="{ row }">
              <JgLedgerSummaryCell :text="classificationDisplayText(row)" />
            </template>
            <template #handlerName="{ row }">
              {{ row.handlerName?.trim() || "—" }}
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
                :fallback="row.approvalStatusLabel"
                :my-approval-turn-state="row.myApprovalTurnState"
                :nodes-ahead-count="row.nodesAheadCount"
                :my-upcoming-node-name="row.myUpcomingNodeName"
              />
            </template>
            <template #createdAt="{ row }">
              <span class="jg-mono-code">{{ dateTime(submittedAtValue(row)) }}</span>
            </template>
            <template #actions="{ row }">
              <t-space
                size="small"
                break-line
              >
                <JgBusinessRecordLink
                  :new-tab="true"
                  business-type="fund_execution"
                  :record-id="row.caseRef"
                  label="查看详情"
                />
                <JgBusinessRecordLink
                  v-if="safeTargetPath(row)"
                  :new-tab="true"
                  :to="safeTargetPath(row)!"
                  label="查看原单"
                />
                <t-link
                  v-if="canWithdrawCase(row)"
                  theme="warning"
                  @click="openWithdrawDialog(row)"
                >
                  撤回审批
                </t-link>
                <t-popconfirm
                  v-if="row.canDeleteDraft"
                  theme="danger"
                  content="确认删除此未提交草稿？删除后不可恢复。"
                  @confirm="handleDeleteDraft(row)"
                >
                  <t-link theme="danger">
                    删除草稿
                  </t-link>
                </t-popconfirm>
              </t-space>
            </template>
          </JgLedgerTable>
        </div>
        <div
          v-else
          class="fund-execution-mobile-wrap"
        >
          <BusinessMobileCards
            :items="mobileCases"
            :loading="loading"
            @open="openMobileCase"
          />
        </div>
      </JgResultState>
    </JgLedgerCard>

    <JgFullscreenActionPage
      v-model:visible="createDrawerVisible"
      title="新建流水认领单"
      subtitle="按银行流水候选创建待分类认领单或沿用原分类的反向认领单。"
      back-label="返回银行流水认领"
      :busy="submitting"
    >
      <t-alert
        v-if="errorMessage"
        theme="error"
        title="暂时无法办理"
        :message="errorMessage"
      />
      <section
        ref="createPurpose"
        tabindex="-1"
        aria-label="新建流水认领单"
        class="fund-execution-workbench__create jg-surface-panel"
      >
        <t-form label-align="top">
          <div class="fund-execution-workbench__form-grid">
            <t-form-item label="办理类型" required-mark>
              <t-radio-group
                v-model="createForm.mode"
                @change="changeCreateMode"
              >
                <t-radio-button
                  v-for="option in createModeOptions"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ option.label }}
                </t-radio-button>
              </t-radio-group>
            </t-form-item>
            <t-form-item
              v-if="createForm.mode === 'reversal'"
              label="原业务事项"
              required-mark
            >
              <t-select
                v-model="createForm.targetSelectionRef"
                :options="reversalSelectOptions"
                :loading="loading"
                filterable
                aria-label="选择原业务事项"
                placeholder="选择系统返回的可反向业务摘要"
              />
            </t-form-item>
            <t-form-item label="银行流水候选" required-mark>
              <t-select
                v-model="createForm.observationSelectionRef"
                :options="observationSelectOptions"
                :loading="loading"
                filterable
                aria-label="选择银行流水候选"
                placeholder="选择已核验且尚未认领的银行流水"
              />
            </t-form-item>
            <t-form-item
              class="fund-execution-workbench__reason"
              label="办理原因"
              required-mark
            >
              <t-textarea
                v-model="createForm.reason"
                :maxlength="500"
                :autosize="{ minRows: 3, maxRows: 5 }"
                placeholder="说明暂存待分类或反向执行的真实业务原因"
              />
            </t-form-item>
          </div>
          <t-alert
            v-if="createForm.mode === 'reversal'"
            theme="info"
            title="反向执行沿用原分类"
            message="反向执行只选择原业务事项和相反方向的银行流水，不提供重新分类入口。"
          />
          <div class="fund-execution-workbench__submit-row">
            <JgActionButton
              variant="outline"
              size="small"
              :disabled="submitting"
              :disabled-reason="submitting ? '正在提交案件，请稍候' : ''"
              @click="createDrawerVisible = false"
            >
              取消
            </JgActionButton>
            <t-button
              theme="primary"
              size="small"
              :loading="submitting"
              @click="submitCreate"
            >
              {{ createForm.mode === "reversal" ? "创建反向执行案件" : "创建待分类案件" }}
            </t-button>
          </div>
        </t-form>
      </section>
    </JgFullscreenActionPage>

    <JgFullscreenActionPage
      v-model:visible="caseDrawerVisible"
      title="流水认领与归类办理"
      :business-code="selectedCase?.caseLabel ?? ''"
      :status-label="selectedCase?.statusLabel ?? ''"
      back-label="返回银行流水认领"
      :busy="submitting"
      wide
      @close="closeCaseDrawer"
    >
      <template #header-actions>
        <ApprovalDocumentDownload
          v-if="selectedCase"
          business-type="fund_execution_case"
          :business-id="selectedCase.caseRef"
          :refresh-key="selectedCase.approvalStatusLabel"
        />
      </template>
      <t-alert
        v-if="errorMessage"
        theme="error"
        title="暂时无法办理"
        :message="errorMessage"
      />
      <div
        v-if="selectedCase"
        class="fund-execution-workbench__drawer"
      >
        <t-card :bordered="true">
          <dl class="fund-execution-workbench__meta">
            <div><dt>业务案件</dt><dd>{{ selectedCase.caseLabel }}</dd></div>
            <div><dt>案件状态</dt><dd>{{ selectedCase.statusLabel }}</dd></div>
            <div v-if="selectedCase.projectName"><dt>所属项目</dt><dd>{{ selectedCase.projectName }}</dd></div>
            <div v-if="selectedCase.counterpartyName"><dt>对手方</dt><dd>{{ selectedCase.counterpartyName }}</dd></div>
            <div v-if="selectedCase.handlerName"><dt>经办人</dt><dd>{{ selectedCase.handlerName }}</dd></div>
            <div><dt>提交时间</dt><dd class="jg-mono-code">{{ dateTime(submittedAtValue(selectedCase)) }}</dd></div>
            <div><dt>银行流水</dt><dd>{{ selectedCase.observationSummary }}</dd></div>
            <div><dt>审批状态</dt><dd>{{ selectedCase.approvalStatusLabel ?? "尚未进入审批" }}</dd></div>
            <div v-if="safeTargetPath(selectedCase)">
              <dt>关联原单</dt>
              <dd>
                <JgBusinessRecordLink
                  :new-tab="true"
                  :to="safeTargetPath(selectedCase)!"
                  label="查看关联原单"
                />
              </dd>
            </div>
          </dl>
        </t-card>

        <ApprovalProgressPanel
          v-if="caseHasApprovalHistory(selectedCase)"
          business-type="fund_execution_case"
          :business-id="selectedCase.caseRef"
          :refresh-key="`${selectedCase.caseRef}:${selectedCase.revision}:${selectedCase.status}:${selectedCase.approvalStatusLabel ?? ''}:${selectedCase.updatedAt}`"
          @loaded="selectedCaseCanReturnToPrevious = Boolean($event?.canReturnToPrevious)"
        />

        <t-alert
          v-if="selectedCase.executionKind === 'reversal'"
          theme="info"
          title="反向执行沿用原分类"
          message="逐轴业务身份和原始后果由系统精确复制，本案件不接受新的分类选择。"
        />

        <t-card
          v-if="selectedCaseCanEditReversalReason"
          title="修改反向执行原因"
          :bordered="true"
        >
          <t-form label-align="top">
            <t-form-item label="办理原因">
              <t-textarea
                v-model="draftReason"
                :maxlength="500"
                :autosize="{ minRows: 2, maxRows: 4 }"
                placeholder="补充或修改反向执行的业务原因"
              />
            </t-form-item>
            <t-button
              theme="primary"
              :loading="submitting"
              @click="saveReversalReason"
            >
              保存反向执行原因
            </t-button>
          </t-form>
        </t-card>

        <t-card
          v-if="caseAllowsClassification(selectedCase)"
          :bordered="true"
        >
          <template #title>
            <span>选择资金分类方案</span>
            <JgBusinessHelp
              title="分类方案说明"
              text="每套方案均由系统按应付、项目资金、主体往来与经营四项口径自动核验生成，请核对后选择并及时提交。"
            />
          </template>
          <t-loading :loading="optionLoading">
            <t-radio-group
              v-model="selectedPlanIndex"
              class="fund-execution-workbench__plans"
            >
              <t-radio
                v-for="(plan, planIndex) in classificationPlans"
                :key="`${planIndex}-${plan.expiresAt}`"
                :value="String(planIndex)"
                :disabled="selectionIsExpired(plan.expiresAt)"
              >
                <div class="fund-execution-workbench__plan">
                  <strong>{{ plan.summary }}</strong>
                  <div
                    v-for="line in plan.lines"
                    :key="line.lineNo"
                    class="fund-execution-workbench__line"
                  >
                    <div>
                      <span>{{ line.summary }}</span>
                      <strong>{{ amountText(line.amountCents) }}</strong>
                    </div>
                    <ul>
                      <li
                        v-for="option in line.axes"
                        :key="option.axis"
                      >
                        <t-tag
                          size="small"
                          variant="light"
                        >
                          {{ FUND_EXECUTION_AXIS_LABELS[option.axis] }}
                        </t-tag>
                        <span>{{ option.summary }}</span>
                      </li>
                    </ul>
                  </div>
                </div>
              </t-radio>
            </t-radio-group>
          </t-loading>
          <t-form label-align="top">
            <t-form-item label="办理原因">
              <t-textarea
                v-model="draftReason"
                :maxlength="500"
                :autosize="{ minRows: 2, maxRows: 4 }"
              />
            </t-form-item>
            <JgActionButton
              theme="primary"
              :disabled="!selectedPlan"
              :disabled-reason="!selectedPlan ? '请先在上方选择一套有效的资金分类方案' : ''"
              :loading="submitting"
              @click="saveClassification"
            >
              保存资金分类修改稿
            </JgActionButton>
          </t-form>
        </t-card>

        <t-card
          title="案件办理"
          :bordered="true"
        >
          <t-form-item
            v-if="actionEnabled(selectedCase, 'approve')"
            label="审批意见（选填）"
          >
            <t-textarea
              v-model="approvalComment"
              :maxlength="500"
              :autosize="{ minRows: 2, maxRows: 4 }"
            />
          </t-form-item>
          <t-space break-line>
            <t-button
              v-if="actionEnabled(selectedCase, 'submit_case')"
              :theme="primaryDetailAction === 'submit_case' ? 'primary' : 'default'"
              :variant="primaryDetailAction === 'submit_case' ? 'base' : 'outline'"
              @click="requestAction('submit_case', selectedCase)"
            >
              提交审批
            </t-button>
            <t-button
              v-if="actionEnabled(selectedCase, 'approve')"
              :theme="primaryDetailAction === 'approve' ? 'primary' : 'default'"
              :variant="primaryDetailAction === 'approve' ? 'base' : 'outline'"
              @click="requestAction('approve', selectedCase)"
            >
              审批通过
            </t-button>
            <t-button
              v-if="canWithdrawCase(selectedCase)"
              theme="warning"
              variant="outline"
              :disabled="submitting"
              @click="openWithdrawDialog(selectedCase)"
            >
              撤回审批
            </t-button>
            <t-button
              v-if="actionEnabled(selectedCase, 'return_approval') && selectedCaseCanReturnToPrevious"
              theme="warning"
              variant="outline"
              @click="requestAction('return_to_previous', selectedCase)"
            >
              退回上一节点
            </t-button>
            <t-button
              v-if="actionEnabled(selectedCase, 'return_approval')"
              theme="danger"
              variant="outline"
              @click="requestAction('return_approval', selectedCase)"
            >
              退回申请人
            </t-button>
            <t-button
              v-if="actionEnabled(selectedCase, 'return_case')"
              theme="danger"
              variant="outline"
              @click="requestAction('return_case', selectedCase)"
            >
              生成退回修改稿
            </t-button>
            <t-button
              v-if="actionEnabled(selectedCase, 'confirm_case')"
              :theme="primaryDetailAction === 'confirm_case' ? 'primary' : 'default'"
              :variant="primaryDetailAction === 'confirm_case' ? 'base' : 'outline'"
              @click="requestAction('confirm_case', selectedCase)"
            >
              确认进入正式账
            </t-button>
            <t-popconfirm
              v-if="selectedCase.canDeleteDraft"
              theme="danger"
              content="确认删除此未提交草稿？删除后不可恢复。"
              @confirm="handleDeleteDraft(selectedCase)"
            >
              <t-button
                theme="danger"
                variant="outline"
                :loading="submitting"
              >
                删除草稿
              </t-button>
            </t-popconfirm>
          </t-space>
        </t-card>

        <FundExecutionSubmissionHistory :snapshots="selectedEntrySnapshots" />
      </div>
    </JgFullscreenActionPage>

    <SensitiveActionDialog
      v-model="actionDialogVisible"
      :title="pendingActionConfig.title"
      :description="pendingActionConfig.description"
      :confirm-text="pendingActionConfig.confirmText"
      :confirm-theme="pendingActionConfig.confirmTheme"
      :require-reason="pendingActionConfig.requireReason"
      reason-label="退回原因"
      :loading="submitting"
      :error="actionError"
      @confirm="executePendingAction"
      @cancel="actionError = ''"
    >
      <ApprovalSelfReviewFields
        v-model:self-review-reason="selfReviewReason"
        v-model:confirmation-password="confirmationPassword"
        :required="requiresSelfReviewConfirmation"
      />
    </SensitiveActionDialog>
    <ApprovalWithdrawDialog
      :visible="Boolean(withdrawTargetCase)"
      :facts="withdrawDialogFacts"
      :loading="submitting"
      :error="withdrawError"
      @update:visible="(val) => { if (!val) closeWithdrawDialog(); }"
      @confirm="confirmWithdrawCase"
      @cancel="closeWithdrawDialog"
    />
  </JgWorkbenchShell>
</template>

<style scoped>
.fund-execution-workbench,
.fund-execution-workbench__drawer,
.fund-execution-workbench__observation,
.fund-execution-workbench__plans,
.fund-execution-workbench__plan,
.fund-execution-workbench__line,
.fund-execution-workbench__line ul {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.fund-execution-workbench__summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(var(--jg-layout-summary-metric-min-width), 1fr));
  gap: var(--jg-space-md);
}

.fund-execution-workbench__form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(var(--jg-layout-form-field-min-width-wide), 1fr));
  gap: var(--jg-space-md) var(--jg-space-lg);
}

.fund-execution-workbench__reason {
  grid-column: 1 / -1;
}

.fund-execution-workbench__create :deep(.t-form),
.fund-execution-workbench__drawer :deep(.t-card__body) {
  display: grid;
  gap: var(--jg-space-lg);
}

.fund-execution-workbench__observation {
  gap: var(--jg-space-xs);
}

.fund-execution-workbench__observation small,
.fund-execution-workbench__line span {
  color: var(--jg-color-text-tertiary);
}

.fund-execution-workbench__meta {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-lg);
  margin: 0;
}

.fund-execution-workbench__meta div {
  display: grid;
  gap: var(--jg-space-xs);
}

.fund-execution-workbench__meta dt {
  color: var(--jg-color-text-tertiary);
}

.fund-execution-workbench__meta dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.fund-execution-workbench__plans {
  align-items: stretch;
}

.fund-execution-workbench__plans :deep(.t-radio) {
  align-items: flex-start;
  margin-right: 0;
  padding: var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.fund-execution-workbench__plan {
  width: 100%;
}

.fund-execution-workbench__line {
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.fund-execution-workbench__line > div,
.fund-execution-workbench__line li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.fund-execution-workbench__line ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.fund-execution-workbench__case-cell {
  display: grid;
  gap: var(--jg-space-xs);
}

.fund-execution-filter-field {
  flex: 0 1 180px;
  min-width: 160px;
}

.fund-execution-filter-field :deep(.t-date-picker),
.fund-execution-filter-field :deep(.t-select__wrap) {
  width: 100%;
  min-width: 0;
}

.fund-execution-workbench__create {
  max-width: var(--jg-layout-form-max-width);
  padding: var(--jg-space-lg);
}

.fund-execution-workbench__submit-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-sm);
}

.fund-execution-ledger :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.fund-execution-ledger :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}

.fund-execution-mobile-wrap {
  display: none;
}

@media (max-width: 767px) {
  .fund-execution-filter-field {
    flex: 1 1 100%;
    min-width: 0;
    width: 100%;
  }

  .fund-execution-mobile-wrap {
    display: block;
    padding: var(--jg-space-sm);
  }

  .fund-execution-workbench__form-grid,
  .fund-execution-workbench__meta {
    grid-template-columns: minmax(0, 1fr);
  }

  .fund-execution-workbench__summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .fund-execution-workbench__line > div,
  .fund-execution-workbench__line li {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
