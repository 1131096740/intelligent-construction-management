<script setup lang="ts">
import { useRoute, useRouter } from "vue-router";
import type { BusinessEntryDraftPayload, BusinessEntrySceneDefinition } from "@jiangkong/shared-domain";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { type TableSort } from "tdesign-vue-next";
import { toastError, toastSuccess } from "../../lib/feedback-toast";

import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import JgPageHeader from "../../components/JgPageHeader.vue";
import ContractRelationshipLedger from "../../components/ContractRelationshipLedger.vue";
import BusinessEntryForm from "../../components/BusinessEntryForm.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../components/ApprovalWithdrawDialog.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import {
  clearRouteQueryKeys,
  readSingleRouteQuery
} from "../../lib/new-tab-navigation";
import { formatUnknownApiError } from "../../api/error-message";
import { formatBeijingDateTime } from "../../lib/date-display";
import { useCompactViewport } from "../../composables/useCompactViewport";
import {
  attestClearingEvent,
  confirmClearingEvent,
  createClearingCase,
  createClearingEvent,
  deleteClearingEventDraft,
  fetchAffiliateClearingAuthorityOptions,
  fetchClearingCapabilities,
  fetchClearingAllocationOptions,
  fetchClearingCase,
  fetchClearingCases,
  reviseClearingEvent,
  reopenClearingEvent,
  returnClearingEvent,
  submitClearingEvent,
  withdrawClearingEvent,
  type ClearingCapabilities,
  type ClearingCaseReadModel,
  type ClearingEventReadModel,
  type ClearingAllocationOption
} from "../../api/clearing.api";
import { fetchProjects, type ProjectOptionReadModel } from "../../api/core-flow-read.api";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode,
  type ProjectOperatingProfileReadModel
} from "../../api/project-operating-profile.api";
import { centsTextToYuanText, formatCentsDisplay, yuanTextToCentsText } from "../../lib/money";
import { formatLedgerStatusToken } from "../../lib/ledger-plain-text";
import {
  CLEARING_AUTHORITY_EVENT_ENTRY_DEFINITION,
  CLEARING_CASE_ENTRY_DEFINITION,
  CLEARING_CONFIRMATION_ENTRY_DEFINITION,
  CLEARING_EVENT_ENTRY_DEFINITION,
  clearingCategoryLabel
} from "./clearing-entry-definitions";
import {
  clearingEventActions,
  clearingKindLabel,
  clearingTimeline
} from "./clearing-workbench.state";
import {
  DEFAULT_CLEARING_CASE_SORT,
  DEFAULT_CLEARING_EVENT_SORT,
  DEFAULT_CLEARING_TIMELINE_SORT,
  resolveClearingCaseCreatedAt,
  resolveClearingEventBusinessReason,
  resolveNextSmoothSort,
  sortClearingCases,
  sortClearingEvents,
  sortClearingTimeline
} from "./clearing-workbench-table.config";

const emptyCapabilities: ClearingCapabilities = {
  availableActions: [],
  read: false,
  prepare: false,
  submit: false,
  attest: false,
  confirm: false,
  return: false,
  reopen: false
};

const loading = ref(false);
const submitting = ref(false);
const errorMessage = ref("");
const caseDialogError = ref("");
const eventDialogError = ref("");
const actionDialogError = ref("");
const retryTarget = ref<"initial" | "project" | null>(null);
const lastErrorKey = ref("");
let activeLoadToken = 0;
let inFlightProjectLoadKey = "";
let inFlightProjectLoadPromise: Promise<void> | null = null;
const projects = ref<ProjectOptionReadModel[]>([]);
const route = useRoute();
const router = useRouter();
const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const isCompact = useCompactViewport();
const selectedProjectId = ref(readSingleRouteQuery(route.query, "projectId"));
const keyword = ref("");
const statusFilter = ref("");
const routeRecordId = computed(() => readSingleRouteQuery(route.query, "recordId"));
const routeProjectId = computed(() => readSingleRouteQuery(route.query, "projectId"));
const routeAuthorityId = computed(() => readSingleRouteQuery(route.query, "authorityId"));
const capabilities = ref<ClearingCapabilities>({ ...emptyCapabilities });
const selectedProjectProfile = ref<ProjectOperatingProfileReadModel | null>(null);
const isSelfOperatedProject = computed(
  () =>
    Boolean(selectedProjectId.value) &&
    resolveProjectContractingMode(selectedProjectProfile.value) === "self_operated"
);
const cases = ref<ClearingCaseReadModel[]>([]);
const authorityOptions = ref<import("../../api/clearing.api").AffiliateClearingAuthorityOption[]>([]);
const allocationOptions = ref<ClearingAllocationOption[]>([]);
const detail = ref<ClearingCaseReadModel | null>(null);
const caseDialogVisible = ref(false);
const eventDialogVisible = ref(false);
const actionDialogVisible = ref(false);
const pendingAction = ref<"submit" | "attest" | "confirm" | "return" | "reopen" | null>(null);
const selectedEvent = ref<ClearingEventReadModel | null>(null);
const editingEvent = ref<ClearingEventReadModel | null>(null);

const caseForm = reactive({
  projectId: "",
  category: "management_fee",
  authoritySelectionRef: "",
  guaranteeTrancheYuan: "",
  governedSubjectKey: "",
  authoritativeGrossCapYuan: ""
});
const eventForm = reactive({
  kind: "estimated",
  amountYuan: "",
  businessReason: "",
  evidenceRef: ""
});
const editingPayableRef = ref("");
const editingPayloadSnapshot = ref<Record<string, unknown>>({});
const confirmationForm = reactive({
  sourceKind: "authority_cap",
  sourceEventVersionId: "",
  sourceSelectionRef: "",
  amountYuan: "",
  pairedWithheldAmountYuan: ""
});

const projectOptions = computed(() => [
  { value: "", label: "全部可见项目" },
  ...projects.value.map((project) => ({
    value: project.id,
    label: `${project.code} · ${project.name}`
  }))
]);
const authorityCaseOptions = computed(() => authorityOptions.value.filter((option) =>
  option.optionKind === "guarantee"
));
const isAuthorityCase = computed(() => Boolean(detail.value?.sourceDiscriminator));
const sourceKindOptions = [
  { value: "authority_cap", label: "经营总额上限" },
  { value: "withheld", label: "已确认暂扣" },
  { value: "final_confirmed", label: "已确认最终扣项" },
  { value: "supplemental", label: "已确认补扣" }
];
const visibleSourceKindOptions = computed(() =>
  isAuthorityCase.value
    ? [
        sourceKindOptions[0],
        ...Array.from(new Set(allocationOptions.value.map((option) => option.sourceKind))).map((kind) => ({
          value: kind,
          label: kind === "withheld" ? "已确认暂扣" : kind === "final_confirmed" ? "已确认最终扣项" : "已确认补扣"
        }))
      ]
    : sourceKindOptions
);
const visibleAllocationOptions = computed(() => allocationOptions.value.filter((option) => option.sourceKind === confirmationForm.sourceKind));
const sourceEventVersionOptions = computed(() =>
  (detail.value?.events ?? []).flatMap((event) =>
    event.kind === confirmationForm.sourceKind
      ? event.versions
        .filter((version) => Boolean(version.confirmation) && version.id !== selectedEvent.value?.id)
        .map((version) => ({
          value: version.id,
          label: `${clearingKindLabel(event.kind)} · 第 ${version.versionNo} 版 · ${formatCentsDisplay(version.amountCents)}`
        }))
      : []
  )
);
const timeline = computed(() => detail.value ? clearingTimeline(detail.value) : []);
const actionTitle = computed(() => ({
  submit: "提交清分事件",
  attest: "实名核验汇总依据",
  confirm: "确认清分事件",
  return: "退回清分事件",
  reopen: "重开清分事件"
}[pendingAction.value ?? "submit"]));
const actionDescription = computed(() => {
  if (pendingAction.value === "confirm") {
    return "确认后将按本次分摊金额正式入账，并同步更新项目经营账。";
  }
  if (pendingAction.value === "attest") return "实名核验只追加当前汇总依据的核验记录；正式确认仍必须由另一自然人财务负责人完成。";
  if (pendingAction.value === "submit") return "提交后生成新的不可变已提交版本，后续修改必须追加版本。";
  if (pendingAction.value === "return") return "退回只改变工作流状态，不覆盖已提交版本。";
  return "重开只允许在已退回状态下继续追加草稿版本。";
});
const requiresAllocation = computed(() =>
  selectedEvent.value
    ? ["final_confirmed", "supplemental", "returned"].includes(selectedEvent.value.kind)
    : false
);
const caseEntryOptions = computed(() => ({
  projectId: projectOptions.value.filter((option) => Boolean(option.value)),
  authoritySelectionRef: authorityCaseOptions.value.map((option) => ({
    value: option.selectionRef,
    label: authorityOptionLabel(option)
  }))
}));
const caseEntryPayload = computed<BusinessEntryDraftPayload>({
  get: () => ({
    sceneKey: CLEARING_CASE_ENTRY_DEFINITION.key,
    definitionVersion: CLEARING_CASE_ENTRY_DEFINITION.version,
    values: { ...caseForm }
  }),
  set: (payload) => assignStringValues(caseForm, payload.values)
});
const activeEventDefinition = computed<BusinessEntrySceneDefinition>(() => {
  if (!isAuthorityCase.value) return CLEARING_EVENT_ENTRY_DEFINITION;
  if (detail.value?.sourceDiscriminator === "construction_enterprise_guarantee") {
    return CLEARING_AUTHORITY_EVENT_ENTRY_DEFINITION;
  }
  return {
    ...CLEARING_AUTHORITY_EVENT_ENTRY_DEFINITION,
    fields: CLEARING_AUTHORITY_EVENT_ENTRY_DEFINITION.fields.filter((field) => field.key !== "amountYuan")
  };
});
const eventEntryPayload = computed<BusinessEntryDraftPayload>({
  get: () => ({
    sceneKey: activeEventDefinition.value.key,
    definitionVersion: activeEventDefinition.value.version,
    values: { ...eventForm }
  }),
  set: (payload) => assignStringValues(eventForm, payload.values)
});
const activeConfirmationDefinition = computed<BusinessEntrySceneDefinition>(() => {
  const fieldKeys = new Set<string>();
  if (requiresAllocation.value) {
    fieldKeys.add("sourceKind");
    fieldKeys.add("amountYuan");
    if (confirmationForm.sourceKind !== "authority_cap") {
      fieldKeys.add(isAuthorityCase.value ? "sourceSelectionRef" : "sourceEventVersionId");
    }
  }
  if (selectedEvent.value?.kind === "pending_reconciliation") {
    fieldKeys.add("pairedWithheldAmountYuan");
  }
  return {
    ...CLEARING_CONFIRMATION_ENTRY_DEFINITION,
    fields: CLEARING_CONFIRMATION_ENTRY_DEFINITION.fields.filter((field) => fieldKeys.has(field.key))
  };
});
const confirmationEntryOptions = computed(() => ({
  sourceKind: visibleSourceKindOptions.value,
  sourceEventVersionId: sourceEventVersionOptions.value,
  sourceSelectionRef: visibleAllocationOptions.value.map((option) => ({
    value: option.selectionRef,
    label: `${option.sourceKind === "withheld" ? "暂扣" : option.sourceKind === "final_confirmed" ? "最终扣项" : "补扣"} · 可用 ${formatCentsDisplay(option.remainingCents)}`
  }))
}));
const confirmationEntryPayload = computed<BusinessEntryDraftPayload>({
  get: () => ({
    sceneKey: CLEARING_CONFIRMATION_ENTRY_DEFINITION.key,
    definitionVersion: CLEARING_CONFIRMATION_ENTRY_DEFINITION.version,
    values: { ...confirmationForm }
  }),
  set: (payload) => assignStringValues(confirmationForm, payload.values)
});

const workflowLabels: Record<string, string> = {
  draft: "草稿",
  submitted: "已提交",
  confirmed: "已确认",
  returned: "已退回"
};

const caseOptions = computed(() => cases.value.map((item) => ({
  value: item.id,
  label: displaySubject(item)
})));

const eventActionEntries = [
  { key: "edit", label: "修订", theme: undefined },
  { key: "submit", label: "提交", theme: undefined },
  { key: "attest", label: "实名核验", theme: undefined },
  { key: "confirm", label: "确认", theme: "primary" },
  { key: "return", label: "退回", theme: "warning" },
  { key: "reopen", label: "重开", theme: undefined }
] as const;

function availableEventActions(event: ClearingEventReadModel) {
  const allowed = clearingEventActions(event, capabilities.value);
  return eventActionEntries.filter(({ key }) => allowed[key]);
}

function selectEventAction(key: typeof eventActionEntries[number]["key"], event: ClearingEventReadModel) {
  if (key === "edit") openEventRevision(event);
  else requestAction(key, event);
}

const caseColumns: readonly JgLedgerColumnDefinition<ClearingCaseReadModel>[] = [
  { key: "subject", label: "受限资金事项", required: true, fixed: "left", defaultWidth: 240, minWidth: 180, cellRole: "full-name" },
  { key: "category", label: "分类", defaultWidth: 136, minWidth: 112, cellRole: "short" },
  { key: "authoritativeGrossCapCents", label: "经营总额（元）", defaultWidth: 168, minWidth: 140, align: "right", cellRole: "money", sortable: true },
  { key: "handlerName", label: "经办人", defaultWidth: 112, minWidth: 92, cellRole: "short" },
  { key: "revision", label: "版本", defaultWidth: 96, minWidth: 80, align: "center", cellRole: "short", sortable: true },
  { key: "status", label: "状态", defaultWidth: 108, minWidth: 92, cellRole: "short" },
  { key: "createdAt", label: "提交时间", defaultWidth: 164, minWidth: 140, cellRole: "time", sortable: true },
  { key: "updatedAt", label: "更新时间", defaultVisible: false, defaultWidth: 164, minWidth: 140, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 108, minWidth: 96, align: "right", cellRole: "actions", resizable: false }
];
const eventColumns: readonly JgLedgerColumnDefinition<ClearingEventReadModel>[] = [
  { key: "kind", label: "经济类型", required: true, fixed: "left", defaultWidth: 140, minWidth: 120, cellRole: "short" },
  { key: "businessReason", label: "事由", defaultWidth: 260, minWidth: 180, cellRole: "summary" },
  { key: "amount", label: "当前金额（元）", defaultWidth: 150, minWidth: 128, align: "right", cellRole: "money", sortable: true },
  { key: "handlerName", label: "经办人", defaultWidth: 112, minWidth: 92, cellRole: "short" },
  { key: "workflowStatus", label: "流程状态", defaultWidth: 116, minWidth: 96, cellRole: "short" },
  { key: "revision", label: "修订", defaultWidth: 88, minWidth: 72, cellRole: "short", sortable: true },
  { key: "createdAt", label: "提交时间", defaultWidth: 164, minWidth: 140, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 248, minWidth: 120, cellRole: "actions", resizable: false }
];
const timelineColumns: readonly JgLedgerColumnDefinition<ReturnType<typeof clearingTimeline>[number]>[] = [
  { key: "kindLabel", label: "类型", required: true, fixed: "left", defaultWidth: 136, minWidth: 112, cellRole: "short" },
  { key: "versionNo", label: "版本", defaultWidth: 88, minWidth: 72, cellRole: "short", sortable: true },
  { key: "workflowStatus", label: "版本状态", defaultWidth: 112, minWidth: 96, cellRole: "short" },
  { key: "amountCents", label: "金额（元）", defaultWidth: 148, minWidth: 124, align: "right", cellRole: "money", sortable: true },
  { key: "createdAt", label: "创建时间", defaultWidth: 176, minWidth: 148, cellRole: "time", sortable: true },
  { key: "confirmedAt", label: "确认时间", defaultWidth: 176, minWidth: 148, cellRole: "time", sortable: true }
];
const caseTablePrefs = useTablePreferences<ClearingCaseReadModel>({
  pageId: "clearing-case-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: caseColumns,
  defaultSort: DEFAULT_CLEARING_CASE_SORT
});
const eventTablePrefs = useTablePreferences<ClearingEventReadModel>({
  pageId: "clearing-event-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: eventColumns,
  defaultSort: DEFAULT_CLEARING_EVENT_SORT
});
const timelineTablePrefs = useTablePreferences<ReturnType<typeof clearingTimeline>[number]>({
  pageId: "clearing-timeline-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: timelineColumns,
  defaultSort: DEFAULT_CLEARING_TIMELINE_SORT
});
const lastCaseSort = ref(caseTablePrefs.sort.value ?? { ...DEFAULT_CLEARING_CASE_SORT });
const lastEventSort = ref(eventTablePrefs.sort.value ?? { ...DEFAULT_CLEARING_EVENT_SORT });
const lastTimelineSort = ref(timelineTablePrefs.sort.value ?? { ...DEFAULT_CLEARING_TIMELINE_SORT });

watch(
  () => caseTablePrefs.storageKey.value,
  () => {
    lastCaseSort.value = caseTablePrefs.sort.value ?? { ...DEFAULT_CLEARING_CASE_SORT };
    lastEventSort.value = eventTablePrefs.sort.value ?? { ...DEFAULT_CLEARING_EVENT_SORT };
    lastTimelineSort.value = timelineTablePrefs.sort.value ?? { ...DEFAULT_CLEARING_TIMELINE_SORT };
  }
);

function handleCaseSortChange(nextSort: TableSort) {
  const resolved = resolveNextSmoothSort(nextSort, lastCaseSort.value, DEFAULT_CLEARING_CASE_SORT);
  lastCaseSort.value = resolved;
  caseTablePrefs.setSort(resolved);
}
function handleResetCasePreferences() {
  lastCaseSort.value = { ...DEFAULT_CLEARING_CASE_SORT };
}
function handleEventSortChange(nextSort: TableSort) {
  const resolved = resolveNextSmoothSort(nextSort, lastEventSort.value, DEFAULT_CLEARING_EVENT_SORT);
  lastEventSort.value = resolved;
  eventTablePrefs.setSort(resolved);
}
function handleResetEventPreferences() {
  lastEventSort.value = { ...DEFAULT_CLEARING_EVENT_SORT };
}
function handleTimelineSortChange(nextSort: TableSort) {
  const resolved = resolveNextSmoothSort(nextSort, lastTimelineSort.value, DEFAULT_CLEARING_TIMELINE_SORT);
  lastTimelineSort.value = resolved;
  timelineTablePrefs.setSort(resolved);
}
function handleResetTimelinePreferences() {
  lastTimelineSort.value = { ...DEFAULT_CLEARING_TIMELINE_SORT };
}
const clearingStatusOptions = [
  { label: "全部状态", value: "" },
  { label: "进行中", value: "active" },
  { label: "草稿", value: "draft" },
  { label: "已结清", value: "settled" },
  { label: "已结束", value: "closed" }
];
const filteredCases = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return cases.value.filter((row) => {
    if (statusFilter.value) {
      const normalized = row.status === "open" ? "active" : row.status;
      if (normalized !== statusFilter.value) return false;
    }
    if (!kw) return true;
    const haystack = [
      displaySubject(row),
      clearingCategoryLabel(row.category),
      caseStatusLabel(row.status),
      row.handlerName ?? ""
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(kw);
  });
});
const sortedFilteredCases = computed(() =>
  sortClearingCases(filteredCases.value, caseTablePrefs.sort.value)
);
const sortedDetailEvents = computed(() =>
  sortClearingEvents(detail.value?.events ?? [], eventTablePrefs.sort.value)
);
const sortedTimeline = computed(() =>
  sortClearingTimeline(timeline.value, timelineTablePrefs.sort.value)
);
const hasActiveFilters = computed(
  () => Boolean(keyword.value.trim()) || Boolean(statusFilter.value)
);
const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (statusFilter.value) {
    const label =
      clearingStatusOptions.find((option) => option.value === statusFilter.value)?.label ??
      statusFilter.value;
    chips.push({ key: "status", label: "状态", valueLabel: label });
  }
  return chips;
});
const clearingCountText = computed(() =>
  hasActiveFilters.value
    ? `匹配 ${filteredCases.value.length} / ${cases.value.length} 项`
    : `共 ${cases.value.length} 项`
);
function resetFilters() {
  keyword.value = "";
  statusFilter.value = "";
}
function removeFilterChip(key: string) {
  if (key === "status") statusFilter.value = "";
}

onMounted(loadInitial);

function isServiceUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const status = (error as { status?: unknown; statusCode?: unknown }).status ??
    (error as { statusCode?: unknown }).statusCode;
  if (status === 503) return true;
  const formatted = formatUnknownApiError(error, "");
  return /\b503\b/u.test(formatted);
}

function recordLoadError(error: unknown, fallback: string, target: "initial" | "project") {
  const serviceUnavailable = isServiceUnavailableError(error);
  const message = serviceUnavailable
    ? "服务暂时繁忙（503），请稍后点击「重试」重新加载"
    : formatUnknownApiError(error, fallback);
  errorMessage.value = message;
  retryTarget.value = target;
  const dedupeKey = `${target}:${selectedProjectId.value || "all"}:${serviceUnavailable ? "503" : message}`;
  if (lastErrorKey.value !== dedupeKey) {
    lastErrorKey.value = dedupeKey;
    toastError(message);
  }
}

function retryLoad() {
  lastErrorKey.value = "";
  if (retryTarget.value === "project" && projects.value.length > 0) {
    void changeProject();
    return;
  }
  void loadInitial();
}

function resetCaseForm() {
  caseForm.projectId = selectedProjectId.value || projects.value[0]?.id || "";
  caseForm.governedSubjectKey = "";
  caseForm.category = "management_fee";
  caseForm.authoritativeGrossCapYuan = "";
  caseForm.authoritySelectionRef = "";
  caseForm.guaranteeTrancheYuan = "";
}

function resetEventForm() {
  editingEvent.value = null;
  eventForm.kind = "estimated";
  eventForm.amountYuan = "";
  eventForm.businessReason = "";
  eventForm.evidenceRef = "";
  editingPayableRef.value = "";
  editingPayloadSnapshot.value = {};
}

function handleCaseDialogClosed() {
  if (!caseDialogVisible.value) resetCaseForm();
}

function handleEventDialogClosed() {
  if (!eventDialogVisible.value) resetEventForm();
}

async function loadInitial(): Promise<void> {
  const loadKey = `initial:${selectedProjectId.value || "__all__"}`;
  if (inFlightProjectLoadPromise && inFlightProjectLoadKey === loadKey) {
    return inFlightProjectLoadPromise;
  }
  const token = ++activeLoadToken;
  loading.value = true;
  errorMessage.value = "";
  retryTarget.value = null;
  const task = (async () => {
    try {
      const [capability, projectRows] = await Promise.all([
        fetchClearingCapabilities(),
        fetchProjects()
      ]);
      if (token !== activeLoadToken) return;
      capabilities.value = capability;
      projects.value = projectRows;
      // 默认展示「全部可见项目」，不再自动筛到首个项目导致其他项目单据被隐藏
      await Promise.all([
        loadCases(),
        loadAuthorityOptions(),
        loadSelectedProjectProfile(selectedProjectId.value)
      ]);
      if (token !== activeLoadToken) return;
      lastErrorKey.value = "";
      if (routeRecordId.value) {
        await openCase(routeRecordId.value, { force: true });
      }
    } catch (error) {
      if (token !== activeLoadToken) return;
      recordLoadError(error, "加载施工企业扣款对账失败", "initial");
    } finally {
      if (token === activeLoadToken) {
        loading.value = false;
      }
      if (inFlightProjectLoadKey === loadKey) {
        inFlightProjectLoadKey = "";
        inFlightProjectLoadPromise = null;
      }
    }
  })();
  inFlightProjectLoadKey = loadKey;
  inFlightProjectLoadPromise = task;
  return task;
}

watch(routeRecordId, (nextRecordId) => {
  if (!nextRecordId) return;
  actionDialogVisible.value = false;
  eventDialogVisible.value = false;
  caseDialogVisible.value = false;
  withdrawDialogVisible.value = false;
  actionDialogError.value = "";
  pendingAction.value = null;
  selectedEvent.value = null;
  if (detail.value?.id === nextRecordId) return;
  void openCase(nextRecordId, { force: true });
});

watch([routeProjectId, routeAuthorityId], ([nextProjectId, nextAuthorityId]) => {
  if (!nextAuthorityId || routeRecordId.value) return;
  actionDialogVisible.value = false;
  eventDialogVisible.value = false;
  caseDialogVisible.value = false;
  withdrawDialogVisible.value = false;
  actionDialogError.value = "";
  pendingAction.value = null;
  selectedEvent.value = null;
  detail.value = null;
  allocationOptions.value = [];
  if (nextProjectId && nextProjectId !== selectedProjectId.value) {
    selectedProjectId.value = nextProjectId;
    void changeProject();
  }
});

function closeDetail() {
  detail.value = null;
  allocationOptions.value = [];
  clearRouteQueryKeys(router, route, ["recordId"]);
}

async function loadCases() {
  cases.value = await fetchClearingCases(selectedProjectId.value || undefined);
  if (detail.value) {
    const stillVisible = cases.value.some((row) => row.id === detail.value?.id);
    if (stillVisible) detail.value = await fetchClearingCase(detail.value.id);
    else detail.value = null;
  }
}

async function loadAuthorityOptions() {
  authorityOptions.value = (await fetchAffiliateClearingAuthorityOptions(selectedProjectId.value || undefined)).options;
}

async function loadSelectedProjectProfile(projectId: string) {
  if (!projectId) {
    selectedProjectProfile.value = null;
    return;
  }
  try {
    selectedProjectProfile.value = await fetchProjectOperatingProfile(projectId);
  } catch {
    selectedProjectProfile.value = null;
  }
}

async function changeProject(): Promise<void> {
  const loadKey = `project:${selectedProjectId.value || "__all__"}`;
  if (inFlightProjectLoadPromise && inFlightProjectLoadKey === loadKey) {
    return inFlightProjectLoadPromise;
  }
  const token = ++activeLoadToken;
  detail.value = null;
  allocationOptions.value = [];
  selectedProjectProfile.value = null;
  clearRouteQueryKeys(router, route, ["recordId"]);
  loading.value = true;
  errorMessage.value = "";
  retryTarget.value = null;
  const task = (async () => {
    try {
      await Promise.all([
        loadCases(),
        loadAuthorityOptions(),
        loadSelectedProjectProfile(selectedProjectId.value)
      ]);
      if (token === activeLoadToken) lastErrorKey.value = "";
    } catch (error) {
      if (token !== activeLoadToken) return;
      recordLoadError(error, "加载清分事项失败", "project");
    } finally {
      if (token === activeLoadToken) {
        loading.value = false;
      }
      if (inFlightProjectLoadKey === loadKey) {
        inFlightProjectLoadKey = "";
        inFlightProjectLoadPromise = null;
      }
    }
  })();
  inFlightProjectLoadKey = loadKey;
  inFlightProjectLoadPromise = task;
  return task;
}

function openCaseRow(context: unknown) {
  const row = (context as { row?: ClearingCaseReadModel } | null | undefined)?.row;
  if (row?.id) void openCase(row.id);
}

async function openCase(caseId: unknown, options: { force?: boolean } = {}) {
  if (typeof caseId !== "string" || (!options.force && loading.value)) return;
  loading.value = true;
  errorMessage.value = "";
  detail.value = null;
  allocationOptions.value = [];
  try {
    const loaded = await fetchClearingCase(caseId);
    const loadedOptions = (await fetchClearingAllocationOptions(caseId)).options;
    if (loaded.projectId && loaded.projectId !== selectedProjectId.value) {
      selectedProjectId.value = loaded.projectId;
      const [projectCases, projectAuthorities] = await Promise.all([
        fetchClearingCases(loaded.projectId),
        fetchAffiliateClearingAuthorityOptions(loaded.projectId),
        loadSelectedProjectProfile(loaded.projectId)
      ]);
      cases.value = projectCases;
      authorityOptions.value = projectAuthorities.options;
    }
    detail.value = loaded;
    allocationOptions.value = loadedOptions;
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "载入清分事项失败");
  } finally {
    loading.value = false;
  }
}

function openCaseCreate() {
  if (!capabilities.value.availableActions.includes("clearing.prepare")) return;
  if (isSelfOperatedProject.value) return;
  caseForm.projectId = selectedProjectId.value || projects.value[0]?.id || "";
  caseForm.governedSubjectKey = "";
  caseForm.category = "management_fee";
  caseForm.authoritativeGrossCapYuan = "";
  caseDialogError.value = "";
  caseForm.authoritySelectionRef = "";
  caseForm.guaranteeTrancheYuan = "";
  caseDialogVisible.value = true;
}

async function saveCase() {
  if (!capabilities.value.availableActions.includes("clearing.prepare")) return;
  caseDialogError.value = "";
  submitting.value = true;
  try {
    const base = {
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: 0,
      category: caseForm.category
    };
    if (caseForm.category === "deposit") {
      if (!caseForm.authoritySelectionRef) throw new Error("请选择系统核验业务选项");
      await createClearingCaseWithCapability({
        ...base,
        authoritySelectionRef: caseForm.authoritySelectionRef,
        guaranteeTrancheAmountCents: caseForm.guaranteeTrancheYuan
          ? yuanTextToCentsText(caseForm.guaranteeTrancheYuan)
          : undefined
      });
    } else {
      const profile = await fetchProjectOperatingProfile(caseForm.projectId);
      if (resolveProjectContractingMode(profile) === "self_operated") {
        throw new Error("自营总包项目无外部施工企业，无需办理施工企业扣款对账与清分");
      }
      if (!profile.constructionEnterprise?.assignmentId) {
        throw new Error("项目尚未设置有效施工企业档案");
      }
      await createClearingCaseWithCapability({
        ...base,
        projectId: caseForm.projectId,
        constructionEnterpriseAssignmentId: profile.constructionEnterprise.assignmentId,
        governedSubjectKey: caseForm.governedSubjectKey.trim(),
        authoritativeGrossCapCents: yuanTextToCentsText(caseForm.authoritativeGrossCapYuan)
      });
    }
    const createdProjectId = caseForm.category === "deposit" ? "" : caseForm.projectId;
    const filterDiffers =
      Boolean(selectedProjectId.value) &&
      Boolean(createdProjectId) &&
      selectedProjectId.value !== createdProjectId;
    caseDialogVisible.value = false;
    await Promise.all([
      loadCases(),
      loadAuthorityOptions(),
      loadSelectedProjectProfile(selectedProjectId.value)
    ]);
    await toastSuccess(
      filterDiffers
        ? "清分事项已创建，可切换至「全部可见项目」或对应项目查看"
        : "清分事项已创建"
    );
  } catch (error) {
    caseDialogError.value = formatUnknownApiError(error, "创建清分事项失败");
  } finally {
    submitting.value = false;
  }
}

function openEventCreate() {
  if (!capabilities.value.availableActions.includes("clearing.prepare")) return;
  eventDialogError.value = "";
  editingEvent.value = null;
  eventForm.kind = "estimated";
  eventForm.amountYuan = "";
  eventForm.businessReason = "";
  eventForm.evidenceRef = "";
  editingPayableRef.value = "";
  editingPayloadSnapshot.value = {};
  eventDialogVisible.value = true;
}

function openEventRevision(event: ClearingEventReadModel) {
  if (!capabilities.value.availableActions.includes("clearing.prepare")) return;
  const current = event.versions.find((version) => version.versionNo === event.currentVersionNo);
  if (!current || event.workflowStatus !== "draft") return;
  eventDialogError.value = "";
  editingEvent.value = event;
  eventForm.kind = event.kind;
  eventForm.amountYuan = centsTextToYuanText(current.amountCents).replaceAll(",", "");
  eventForm.businessReason = typeof current.payloadSnapshot.businessReason === "string" ? current.payloadSnapshot.businessReason : "";
  eventForm.evidenceRef = typeof current.payloadSnapshot.evidenceRef === "string" ? current.payloadSnapshot.evidenceRef : "";
  editingPayableRef.value = current.payableRef ?? "";
  editingPayloadSnapshot.value = { ...current.payloadSnapshot };
  eventDialogVisible.value = true;
}

async function saveEvent() {
  if (!capabilities.value.availableActions.includes("clearing.prepare")) return;
  if (!detail.value) return;
  eventDialogError.value = "";
  submitting.value = true;
  try {
    const base = {
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: editingEvent.value?.revision ?? detail.value.revision,
      kind: eventForm.kind,
    };
    const body = isAuthorityCase.value
      ? {
          ...base,
          amountCents: detail.value.sourceDiscriminator === "construction_enterprise_guarantee"
            ? yuanTextToCentsText(eventForm.amountYuan)
            : undefined,
          businessReason: eventForm.businessReason.trim(),
          evidenceRef: eventForm.evidenceRef.trim() || undefined
        }
      : {
          ...base,
          amountCents: yuanTextToCentsText(eventForm.amountYuan),
          payableRef: editingPayableRef.value || undefined,
          payload: {
            ...editingPayloadSnapshot.value,
            ...(eventForm.businessReason.trim()
              ? { businessReason: eventForm.businessReason.trim() }
              : {}),
            ...(eventForm.evidenceRef.trim()
              ? { evidenceRef: eventForm.evidenceRef.trim() }
              : {})
          }
        };
    const isRevision = Boolean(editingEvent.value);
    if (editingEvent.value) await reviseClearingEventWithCapability(editingEvent.value.id, body);
    else await createClearingEventWithCapability(detail.value.id, body);
    eventDialogVisible.value = false;
    editingEvent.value = null;
    await refreshDetail();
    await toastSuccess(isRevision ? "清分草稿已修订" : "清分草稿已创建");
  } catch (error) {
    eventDialogError.value = formatUnknownApiError(error, "创建清分草稿失败");
  } finally {
    submitting.value = false;
  }
}

function requestAction(action: "submit" | "attest" | "confirm" | "return" | "reopen", event: ClearingEventReadModel) {
  actionDialogError.value = "";
  pendingAction.value = action;
  selectedEvent.value = event;
  const current = event.versions.find((version) => version.versionNo === event.currentVersionNo);
  confirmationForm.sourceKind = isAuthorityCase.value
    ? event.kind === "returned" ? allocationOptions.value[0]?.sourceKind ?? "withheld" : "authority_cap"
    : event.kind === "returned" ? "final_confirmed" : "authority_cap";
  confirmationForm.sourceEventVersionId = "";
  confirmationForm.sourceSelectionRef = "";
  confirmationForm.amountYuan = current ? centsTextToYuanText(current.amountCents).replaceAll(",", "") : "";
  confirmationForm.pairedWithheldAmountYuan = event.kind === "pending_reconciliation" && current
    ? centsTextToYuanText(current.amountCents).replaceAll(",", "")
    : "";
  actionDialogVisible.value = true;
}

async function executeAction(values: { reason: string }) {
  const event = selectedEvent.value;
  const action = pendingAction.value;
  if (!event || !action) return;
  actionDialogError.value = "";
  submitting.value = true;
  try {
    const base = {
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: event.revision
    };
    if (action === "submit") {
      if (!capabilities.value.availableActions.includes("clearing.submit")) return;
      await submitClearingEventWithCapability(event.id, base);
    }
    if (action === "attest") {
      if (!capabilities.value.availableActions.includes("clearing.attest")) return;
      await attestClearingEventWithCapability(event.id, base);
    }
    if (action === "return") {
      if (!capabilities.value.availableActions.includes("clearing.return")) return;
      await returnClearingEventWithCapability(event.id, { ...base, reason: values.reason });
    }
    if (action === "reopen") {
      if (!capabilities.value.availableActions.includes("clearing.reopen")) return;
      await reopenClearingEventWithCapability(event.id, { ...base, reason: values.reason });
    }
    if (action === "confirm") {
      if (!capabilities.value.availableActions.includes("clearing.confirm")) return;
      const allocations = requiresAllocation.value
        ? [{
            sourceKind: confirmationForm.sourceKind,
            sourceEventVersionId: confirmationForm.sourceKind === "authority_cap"
              ? undefined
              : isAuthorityCase.value ? undefined : confirmationForm.sourceEventVersionId.trim(),
            sourceSelectionRef: isAuthorityCase.value && confirmationForm.sourceKind !== "authority_cap"
              ? confirmationForm.sourceSelectionRef
              : undefined,
            amountCents: yuanTextToCentsText(confirmationForm.amountYuan)
          }]
        : [];
      await confirmClearingEventWithCapability(event.id, {
        ...base,
        allocations,
        pairedWithheldAmountCents: event.kind === "pending_reconciliation"
          ? yuanTextToCentsText(confirmationForm.pairedWithheldAmountYuan)
          : undefined
      });
    }
    actionDialogVisible.value = false;
    await refreshDetail();
    await toastSuccess("清分状态已更新");
    if ((action === "attest" || action === "confirm" || action === "return") && getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action,
          businessType: isAuthorityCase.value ? "affiliate_clearing_authority" : "clearing_event",
          businessId: event.id,
          routeFullPath: route.fullPath ?? ""
        },
        { userId: auth?.user?.id }
      );
    }
  } catch (error) {
    if ((action === "attest" || action === "confirm" || action === "return") && getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(error, {
        action,
        businessType: isAuthorityCase.value ? "affiliate_clearing_authority" : "clearing_event",
        businessId: event.id,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        actionDialogVisible.value = false;
        actionDialogError.value = "";
        return;
      }
    }
    actionDialogError.value = formatUnknownApiError(error, "清分操作失败");
  } finally {
    submitting.value = false;
  }
}

async function refreshDetail() {
  if (!detail.value) return;
  detail.value = await fetchClearingCase(detail.value.id);
  allocationOptions.value = (await fetchClearingAllocationOptions(detail.value.id)).options;
  await loadCases();
}

async function createClearingCaseWithCapability(body: Parameters<typeof createClearingCase>[0]) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.prepare");
  if (!operationAllowed) throw new Error("当前用户不可创建清分事项");
  return createClearingCase(body);
}

async function createClearingEventWithCapability(
  caseId: string,
  body: Parameters<typeof createClearingEvent>[1]
) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.prepare");
  if (!operationAllowed) throw new Error("当前用户不可创建清分事件");
  return createClearingEvent(caseId, body);
}

async function reviseClearingEventWithCapability(
  eventId: string,
  body: Parameters<typeof reviseClearingEvent>[1]
) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.prepare");
  if (!operationAllowed) throw new Error("当前用户不可修订清分事件");
  return reviseClearingEvent(eventId, body);
}

async function submitClearingEventWithCapability(
  eventId: string,
  body: Parameters<typeof submitClearingEvent>[1]
) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.submit");
  if (!operationAllowed) throw new Error("当前用户不可提交清分事件");
  return submitClearingEvent(eventId, body);
}

async function confirmClearingEventWithCapability(
  eventId: string,
  body: Parameters<typeof confirmClearingEvent>[1]
) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.confirm");
  if (!operationAllowed) throw new Error("当前用户不可确认清分事件");
  return confirmClearingEvent(eventId, body);
}

async function attestClearingEventWithCapability(
  eventId: string,
  body: Parameters<typeof attestClearingEvent>[1]
) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.attest");
  if (!operationAllowed) throw new Error("当前用户不可实名核验汇总清分依据");
  return attestClearingEvent(eventId, body);
}

async function returnClearingEventWithCapability(
  eventId: string,
  body: Parameters<typeof returnClearingEvent>[1]
) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.return");
  if (!operationAllowed) throw new Error("当前用户不可退回清分事件");
  return returnClearingEvent(eventId, body);
}

async function reopenClearingEventWithCapability(
  eventId: string,
  body: Parameters<typeof reopenClearingEvent>[1]
) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.reopen");
  if (!operationAllowed) throw new Error("当前用户不可重开清分事件");
  return reopenClearingEvent(eventId, body);
}

async function deleteClearingEventDraftWithCapability(event: ClearingEventReadModel) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.prepare");
  if (!operationAllowed) throw new Error("当前用户不可删除施工企业扣款对账草稿");
  return deleteClearingEventDraft(event.id, event.revision);
}

const withdrawDialogVisible = ref(false);
const withdrawTargetEvent = ref<ClearingEventReadModel | null>(null);
const withdrawDialogError = ref("");

const withdrawDialogFacts = computed<ApprovalWithdrawFact[]>(() => {
  const event = withdrawTargetEvent.value;
  if (!event) return [];
  return [
    { label: "事件类型", value: clearingKindLabel(event.kind), emphasis: true },
    { label: "当前金额", value: currentAmount(event), emphasis: true },
    { label: "业务事由", value: eventBusinessReason(event) || "—" }
  ];
});

function openWithdrawEventDialog(event: ClearingEventReadModel) {
  if (!event.canWithdraw || submitting.value) return;
  withdrawTargetEvent.value = event;
  withdrawDialogError.value = "";
  withdrawDialogVisible.value = true;
}

async function withdrawClearingEventWithCapability(
  event: ClearingEventReadModel,
  reason: string
) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.submit");
  if (!operationAllowed) throw new Error("当前用户不可撤回清分事件");
  return withdrawClearingEvent(event.id, {
    expectedRevision: event.revision,
    idempotencyKey: crypto.randomUUID(),
    reason
  });
}

async function handleWithdrawEventConfirm(reason: string) {
  const event = withdrawTargetEvent.value;
  if (!event || submitting.value) return;
  submitting.value = true;
  withdrawDialogError.value = "";
  try {
    await withdrawClearingEventWithCapability(event, reason);
    withdrawDialogVisible.value = false;
    withdrawTargetEvent.value = null;
    await refreshDetail();
    await toastSuccess("清分事件已撤回至草稿，可修改后重新提交");
  } catch (error) {
    withdrawDialogError.value = formatUnknownApiError(error, "撤回清分事件失败");
  } finally {
    submitting.value = false;
  }
}

async function handleDeleteEventDraft(event: ClearingEventReadModel) {
  if (submitting.value) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    await deleteClearingEventDraftWithCapability(event);
    await loadCases();
    await toastSuccess("未提交草稿已删除");
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "删除施工企业扣款对账草稿失败");
  } finally {
    submitting.value = false;
  }
}

function currentAmount(event: ClearingEventReadModel) {
  const cents = event.versions.find((version) => version.versionNo === event.currentVersionNo)?.amountCents;
  return cents === undefined ? "—" : formatCentsDisplay(cents);
}

function assignStringValues(
  target: Record<string, string>,
  values: Record<string, unknown>
) {
  for (const key of Object.keys(target)) {
    const value = values[key];
    target[key] = typeof value === "string" ? value : "";
  }
}

function displaySubject(row: ClearingCaseReadModel) {
  if (row.sourceDiscriminator === "construction_enterprise_guarantee") return "保证金义务";
  return row.governedSubjectKey;
}

function authorityOptionLabel(option: import("../../api/clearing.api").AffiliateClearingAuthorityOption) {
  const cap = option.grossCapCents ? ` · 上限 ${formatCentsDisplay(option.grossCapCents)}` : "";
  const period = option.period ? ` · ${option.period}` : "";
  return `${option.label ?? "系统核验业务选项"}${period}${cap}`;
}

function caseStatusLabel(status: string) {
  return ({ active: "进行中", open: "进行中", closed: "已结束", draft: "草稿", settled: "已结清" } as Record<string, string>)[status] ?? formatLedgerStatusToken(status, "其他状态");
}

function caseStatusTheme(status: string): "primary" | "success" | "default" | "warning" {
  if (status === "closed" || status === "settled") return "success";
  if (status === "active" || status === "open") return "primary";
  return "default";
}

function eventBusinessReason(event: ClearingEventReadModel) {
  return resolveClearingEventBusinessReason(event);
}

function formatDate(value: string | null | undefined) {
  return formatBeijingDateTime(value ?? null, { seconds: true });
}

function formatCompactDateTime(value: string | null | undefined) {
  return formatBeijingDateTime(value ?? null);
}
</script>

<template>
  <section class="clearing-workbench jg-responsive-detail">
    <JgPageHeader title="施工企业扣款对账">
      <template #actions>
        <t-button
          v-if="capabilities.prepare"
          theme="primary"
          size="medium"
          :disabled="isSelfOperatedProject || loading || submitting"
          @click="openCaseCreate"
        >
          新建扣款对账事项
        </t-button>
      </template>
    </JgPageHeader>

    <t-alert
      v-if="isSelfOperatedProject"
      theme="info"
      :close="false"
      message="自营总包项目无外部施工企业，无需办理施工企业扣款对账与清分"
    />

    <t-alert
      v-if="errorMessage"
      theme="error"
      :close="false"
      :message="errorMessage"
    >
      <template #operation>
        <t-button
          size="small"
          variant="outline"
          :loading="loading"
          @click="retryLoad"
        >
          重试
        </t-button>
      </template>
    </t-alert>

    <JgLedgerCard
      class="clearing-ledger"
      title="项目与扣款对账事项"
      :count-text="clearingCountText"
      aria-label="项目与扣款对账事项台账"
    >
      <template #toolbar>
        <JgFilterBar
          v-model:keyword="keyword"
          filter-mode="client-all"
          embedded
          keyword-placeholder="搜索受限资金事项 / 分类 / 状态"
          keyword-aria-label="搜索施工企业扣款对账事项"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-reset="true"
          :loading="loading"
          @reset="resetFilters"
          @remove-chip="removeFilterChip"
        >
          <template #primary>
            <div class="clearing-filter-project">
              <t-select
                v-model="selectedProjectId"
                :options="projectOptions"
                size="medium"
                filterable
                :disabled="loading"
                placeholder="全部可见项目"
                aria-label="按项目筛选"
                @change="changeProject"
              />
            </div>
            <div class="clearing-filter-status">
              <t-select
                v-model="statusFilter"
                :options="clearingStatusOptions"
                size="medium"
                clearable
                placeholder="全部状态"
                aria-label="按状态筛选"
                :disabled="loading"
              />
            </div>
            <label class="clearing-mobile-case-picker">
              <span>扣款对账事项</span>
              <t-select
                :value="detail?.id || ''"
                :options="caseOptions"
                size="medium"
                :loading="loading"
                :disabled="loading"
                placeholder="选择现有扣款对账事项"
                @change="openCase"
              />
            </label>
          </template>
          <template #actions>
            <span class="clearing-toolbar-hint">点击下方对账事项即可展开版本明细与核验操作</span>
          </template>
        </JgFilterBar>
      </template>
      <t-empty
        v-if="!loading && sortedFilteredCases.length === 0"
        title="暂无扣款对账事项"
        :description="capabilities.prepare && !isSelfOperatedProject ? '可按项目新建施工企业扣款对账事项，或调整筛选条件查看。' : '当前岗位为只读或项目无需办理扣款对账，暂无可查阅的事项。'"
      >
        <template
          v-if="capabilities.prepare && !isSelfOperatedProject"
          #action
        >
          <t-button
            theme="primary"
            size="medium"
            :disabled="submitting"
            @click="openCaseCreate"
          >
            新建扣款对账事项
          </t-button>
        </template>
      </t-empty>
      <div
        v-else-if="!isCompact"
        class="desktop-tables"
      >
        <JgLedgerTable
          row-key="id"
          size="small"
          scroll-mode="viewport"
          :preferences="caseTablePrefs"
          :data="sortedFilteredCases"
          :loading="loading"
          empty="暂无扣款对账事项"
          @row-click="openCaseRow"
          @sort-change="handleCaseSortChange"
          @reset-preferences="handleResetCasePreferences"
        >
          <template #subject="{ row }">
            <JgBusinessRecordLink
              :new-tab="false"
              business-type="clearing"
              :record-id="row.id"
              :route-context="{ projectId: row.projectId || selectedProjectId }"
              :label="displaySubject(row)"
              stop-propagation
            />
          </template>
          <template #category="{ row }">
            {{ clearingCategoryLabel(row.category) }}
          </template>
          <template #authoritativeGrossCapCents="{ row }">
            <span class="clearing-amount jg-money">{{ formatCentsDisplay(row.authoritativeGrossCapCents) }}</span>
          </template>
          <template #handlerName="{ row }">
            {{ row.handlerName?.trim() || "—" }}
          </template>
          <template #revision="{ row }">
            <span class="clearing-revision">第 {{ row.revision }} 版</span>
          </template>
          <template #status="{ row }">
            <t-tag
              size="small"
              variant="light"
              :theme="caseStatusTheme(row.status)"
            >
              {{ caseStatusLabel(row.status) }}
            </t-tag>
          </template>
          <template #createdAt="{ row }">
            <span class="jg-mono-code">{{ formatCompactDateTime(resolveClearingCaseCreatedAt(row)) }}</span>
          </template>
          <template #updatedAt="{ row }">
            <span class="jg-mono-code">{{ formatCompactDateTime(row.updatedAt) }}</span>
          </template>
          <template #actions="{ row }">
            <JgBusinessRecordLink
              :new-tab="false"
              business-type="clearing"
              :record-id="row.id"
              :route-context="{ projectId: row.projectId || selectedProjectId }"
              label="查看明细"
              stop-propagation
            />
          </template>
        </JgLedgerTable>
      </div>
      <div
        v-else
        class="clearing-mobile-cards"
      >
        <article
          v-for="row in sortedFilteredCases"
          :key="row.id"
          class="clearing-mobile-card"
        >
          <div class="clearing-mobile-card__head">
            <strong>{{ displaySubject(row) }}</strong>
            <t-tag
              size="small"
              variant="light"
              :theme="caseStatusTheme(row.status)"
            >
              {{ caseStatusLabel(row.status) }}
            </t-tag>
          </div>
          <dl class="clearing-mobile-card__kv">
            <div><dt>分类</dt><dd>{{ clearingCategoryLabel(row.category) }}</dd></div>
            <div><dt>经营总额</dt><dd class="jg-money">{{ formatCentsDisplay(row.authoritativeGrossCapCents) }}</dd></div>
            <div><dt>经办人</dt><dd>{{ row.handlerName?.trim() || "—" }}</dd></div>
            <div><dt>版本</dt><dd>第 {{ row.revision }} 版</dd></div>
            <div><dt>提交时间</dt><dd class="jg-mono-code">{{ formatCompactDateTime(resolveClearingCaseCreatedAt(row)) }}</dd></div>
          </dl>
          <div class="clearing-mobile-card__foot">
            <JgBusinessRecordLink
              :new-tab="false"
              business-type="clearing"
              :record-id="row.id"
              :route-context="{ projectId: row.projectId || selectedProjectId }"
              appearance="mobile-primary"
              label="查看明细"
            />
          </div>
        </article>
        <p
          v-if="!loading && !filteredCases.length"
          class="clearing-mobile-empty"
        >
          暂无扣款对账事项
        </p>
      </div>
    </JgLedgerCard>

    <t-card
      v-if="detail"
      class="panel"
      :title="`事项：${displaySubject(detail)}`"
    >
      <template #actions>
        <t-space size="small">
          <t-button
            variant="outline"
            @click="closeDetail"
          >
            关闭详情
          </t-button>
          <t-button
            v-if="capabilities.prepare"
            theme="primary"
            @click="openEventCreate"
          >
            新增事件草稿
          </t-button>
        </t-space>
      </template>
      <dl class="case-facts">
        <div v-if="!detail.sourceDiscriminator">
          <dt>项目</dt>
          <dd>{{ projectOptions.find((option) => option.value === detail?.projectId)?.label || "当前项目" }}</dd>
        </div>
        <div v-if="!detail.sourceDiscriminator">
          <dt>施工企业档案</dt>
          <dd>已按当前项目档案确认</dd>
        </div>
        <div v-if="detail.sourceDiscriminator">
          <dt>业务依据</dt>
          <dd>已按系统核验资料冻结</dd>
        </div>
        <div v-if="detail.sourceDiscriminator">
          <dt>来源</dt>
          <dd>保证金义务</dd>
        </div>
        <div>
          <dt>经营总额</dt>
          <dd class="jg-money">{{ formatCentsDisplay(detail.authoritativeGrossCapCents) }}</dd>
        </div>
        <div>
          <dt>事项修订</dt>
          <dd>{{ detail.revision }}</dd>
        </div>
      </dl>
      <div v-if="!isCompact" class="desktop-tables">
        <JgLedgerTable
          row-key="id"
          size="small"
          :preferences="eventTablePrefs"
          :data="sortedDetailEvents"
          empty="暂无清分事件"
          @sort-change="handleEventSortChange"
          @reset-preferences="handleResetEventPreferences"
        >
          <template #kind="{ row }">{{ clearingKindLabel(row.kind) }}</template>
          <template #businessReason="{ row }">
            <JgLedgerSummaryCell :text="eventBusinessReason(row)" />
          </template>
          <template #handlerName="{ row }">
            {{ row.handlerName?.trim() || "—" }}
          </template>
          <template #workflowStatus="{ row }">{{ workflowLabels[row.workflowStatus] ?? formatLedgerStatusToken(row.workflowStatus, "状态待核对") }}</template>
          <template #amount="{ row }"><span class="jg-money">{{ currentAmount(row) }}</span></template>
          <template #createdAt="{ row }">
            <span class="jg-mono-code">{{ formatCompactDateTime(row.createdAt) }}</span>
          </template>
          <template #actions="{ row }">
            <t-space break-line>
              <t-link
                v-for="action in availableEventActions(row)"
                :key="action.key"
                :theme="action.theme"
                @click="selectEventAction(action.key, row)"
              >
                {{ action.label }}
              </t-link>
              <t-link
                v-if="row.canWithdraw"
                theme="warning"
                @click="openWithdrawEventDialog(row)"
              >
                撤回
              </t-link>
              <t-popconfirm
                v-if="row.canDeleteDraft"
                theme="danger"
                content="确认删除此未提交草稿？删除后不可恢复。"
                @confirm="handleDeleteEventDraft(row)"
              >
                <t-link theme="danger">
                  删除草稿
                </t-link>
              </t-popconfirm>
            </t-space>
          </template>
        </JgLedgerTable>
      </div>
      <section v-else class="compact-items fact-list" aria-label="清分事件">
        <t-empty v-if="!sortedDetailEvents.length" description="暂无清分事件" />
        <article v-for="event in sortedDetailEvents" :key="event.id" class="fact-card">
          <div class="fact-heading">
            <h3>{{ clearingKindLabel(event.kind) }}</h3>
            <t-tag variant="light">{{ workflowLabels[event.workflowStatus] ?? formatLedgerStatusToken(event.workflowStatus, "状态待核对") }}</t-tag>
          </div>
          <dl class="card-fields">
            <div><dt>当前金额</dt><dd class="jg-money">{{ currentAmount(event) }}</dd></div>
            <div><dt>事由</dt><dd>{{ eventBusinessReason(event) || "—" }}</dd></div>
            <div><dt>经办人</dt><dd>{{ event.handlerName?.trim() || "—" }}</dd></div>
            <div><dt>提交时间</dt><dd>{{ formatCompactDateTime(event.createdAt) }}</dd></div>
            <div><dt>修订</dt><dd>{{ event.revision }}</dd></div>
          </dl>
          <div v-if="availableEventActions(event).length || event.canWithdraw || event.canDeleteDraft" class="jg-responsive-actions">
            <t-button
              v-for="action in availableEventActions(event)"
              :key="action.key"
              :theme="action.key === 'confirm' ? 'primary' : 'default'"
              variant="outline"
              @click="selectEventAction(action.key, event)"
            >
              {{ action.label }}
            </t-button>
            <t-button
              v-if="event.canWithdraw"
              theme="warning"
              variant="outline"
              @click="openWithdrawEventDialog(event)"
            >
              撤回
            </t-button>
            <t-popconfirm
              v-if="event.canDeleteDraft"
              theme="danger"
              content="确认删除此未提交草稿？删除后不可恢复。"
              @confirm="handleDeleteEventDraft(event)"
            >
              <t-button
                theme="danger"
                variant="outline"
              >
                删除草稿
              </t-button>
            </t-popconfirm>
          </div>
        </article>
      </section>
    </t-card>

    <t-card
      v-if="detail"
      class="panel"
      title="变更历史记录"
    >
      <div v-if="!isCompact" class="desktop-tables">
        <JgLedgerTable
          row-key="key"
          size="small"
          :preferences="timelineTablePrefs"
          :data="sortedTimeline"
          empty="暂无版本记录"
          @sort-change="handleTimelineSortChange"
          @reset-preferences="handleResetTimelinePreferences"
        >
          <template #workflowStatus="{ row }">{{ workflowLabels[row.workflowStatus] ?? formatLedgerStatusToken(row.workflowStatus, "状态待核对") }}</template>
          <template #amountCents="{ row }"><span class="jg-money">{{ formatCentsDisplay(row.amountCents) }}</span></template>
          <template #createdAt="{ row }"><span class="jg-mono-code">{{ formatDate(row.createdAt) }}</span></template>
          <template #confirmedAt="{ row }"><span class="jg-mono-code">{{ formatDate(row.confirmedAt) }}</span></template>
        </JgLedgerTable>
      </div>
      <ol v-else class="compact-items fact-list">
        <li v-if="!sortedTimeline.length"><t-empty description="暂无版本记录" /></li>
        <li v-for="version in sortedTimeline" :key="version.key" class="fact-card">
          <div class="fact-heading">
            <h3>{{ version.kindLabel }} · 第 {{ version.versionNo }} 版</h3>
            <t-tag variant="light">{{ workflowLabels[version.workflowStatus] ?? formatLedgerStatusToken(version.workflowStatus, "状态待核对") }}</t-tag>
          </div>
          <dl class="card-fields">
            <div><dt>金额</dt><dd class="jg-money">{{ formatCentsDisplay(version.amountCents) }}</dd></div>
            <div><dt>创建时间</dt><dd>{{ formatDate(version.createdAt) }}</dd></div>
            <div><dt>确认时间</dt><dd>{{ formatDate(version.confirmedAt) }}</dd></div>
          </dl>
        </li>
      </ol>
    </t-card>

    <ContractRelationshipLedger :project-id="selectedProjectId" initial-section="settlements" />

    <t-dialog
      attach="body"
      v-model:visible="caseDialogVisible"
      header="新建扣款对账事项"
      width="min(680px, 94vw)"
      :confirm-btn="{ loading: submitting }"
      :close-on-esc-keydown="!submitting"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="saveCase"
      @closed="() => { caseDialogError = ''; handleCaseDialogClosed(); }"
    >
      <t-alert
        v-if="caseDialogError"
        class="clearing-dialog__error"
        theme="error"
        :message="caseDialogError"
      />
      <t-form label-align="top">
        <BusinessEntryForm
          v-model="caseEntryPayload"
          :definition="CLEARING_CASE_ENTRY_DEFINITION"
          :options-by-field="caseEntryOptions"
        />
        <template v-if="caseForm.category === 'deposit'">
          <t-alert
            theme="info"
            :close="false"
            message="协议、返还条件和金额上限由系统确认。"
          />
        </template>
      </t-form>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="eventDialogVisible"
      :header="editingEvent ? '修改扣款对账草稿' : '新增扣款对账草稿'"
      width="min(680px, 94vw)"
      :confirm-btn="{ loading: submitting }"
      :close-on-esc-keydown="!submitting"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="saveEvent"
      @closed="() => { eventDialogError = ''; handleEventDialogClosed(); }"
    >
      <t-alert
        v-if="eventDialogError"
        class="clearing-dialog__error"
        theme="error"
        :message="eventDialogError"
      />
      <t-form label-align="top">
        <BusinessEntryForm
          v-model="eventEntryPayload"
          :definition="activeEventDefinition"
        />
        <template v-if="isAuthorityCase">
          <t-alert
            theme="info"
            :close="false"
            message="正式金额和业务依据均由系统核验确认；页面不接受自行填写的技术内容或内部关联编号。"
          />
        </template>
      </t-form>
    </t-dialog>

    <SensitiveActionDialog
      v-model="actionDialogVisible"
      :title="actionTitle"
      :description="actionDescription"
      :confirm-theme="pendingAction === 'return' || pendingAction === 'reopen' ? 'danger' : 'primary'"
      :loading="submitting"
      :error="actionDialogError"
      :require-reason="pendingAction === 'return' || pendingAction === 'reopen'"
      @confirm="executeAction"
      @cancel="actionDialogError = ''"
    >
      <div
        v-if="pendingAction === 'confirm'"
        class="confirmation-fields"
      >
        <BusinessEntryForm
          v-model="confirmationEntryPayload"
          :definition="activeConfirmationDefinition"
          :options-by-field="confirmationEntryOptions"
        />
      </div>
    </SensitiveActionDialog>

    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialogVisible"
      title="撤回清分事件提交"
      :facts="withdrawDialogFacts"
      extra-hint="撤回后将生成新的草稿版本，您可修改金额或依据后重新提交确认。"
      :loading="submitting"
      :error="withdrawDialogError"
      confirm-text="确认撤回"
      cancel-text="继续等待确认"
      @confirm="handleWithdrawEventConfirm"
    />
  </section>
</template>

<style scoped>
.clearing-workbench,
.confirmation-fields {
  display: grid;
  gap: var(--jg-space-md);
}

.clearing-dialog__error {
  margin-bottom: var(--jg-space-md);
}

.clearing-ledger__head {
  justify-content: space-between;
  min-height: 44px;
}

.clearing-ledger__head h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.clearing-ledger__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.clearing-ledger :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.clearing-ledger :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}
.clearing-amount {
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--jg-color-text-primary);
}
.clearing-revision {
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.clearing-mobile-cards {
  display: none;
}
.clearing-mobile-card {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}
.clearing-mobile-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
.clearing-mobile-card__head strong {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}
.clearing-mobile-card__kv {
  display: grid;
  gap: 6px;
  margin: 4px 0 0;
  font-size: var(--jg-font-size-meta);
}
.clearing-mobile-card__kv > div {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}
.clearing-mobile-card__foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-xs);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}
.clearing-mobile-empty {
  margin: 0;
  padding: var(--jg-space-md);
  text-align: center;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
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
.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
}
.clearing-filter-project {
  width: 280px;
  max-width: 100%;
}
.clearing-filter-status {
  width: 180px;
  max-width: 100%;
}
.clearing-mobile-case-picker {
  display: none;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.clearing-toolbar-hint {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.case-facts { display: grid; gap: var(--jg-space-md); margin: 0 0 var(--jg-space-md); grid-template-columns: repeat(2, minmax(0, 1fr)); }
.case-facts > div,
.fact-card {
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}
dt { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
dd { margin: 0; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.panel { min-width: 0; }
.compact-items { display: none; }
.fact-list { list-style: none; margin: 0; padding: 0; }
.fact-heading { display: flex; justify-content: space-between; flex-wrap: wrap; gap: var(--jg-space-xs); }
.fact-heading h3 { margin: 0; font-size: var(--jg-font-size-section-title); }
.card-fields { display: grid; gap: var(--jg-space-xs); margin: var(--jg-space-sm) 0; }
.card-fields > div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--jg-space-xs) var(--jg-space-sm); }

@media (max-width: 767px) {
  .panel :deep(.t-card__header) {
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--jg-space-sm);
  }
  .panel :deep(.t-card__title) {
    word-break: break-word;
    overflow-wrap: anywhere;
  }
  .panel :deep(.t-card__actions) {
    flex-wrap: wrap;
    max-width: 100%;
  }
  .case-facts { grid-template-columns: 1fr; }
  .desktop-tables { display: none; }
  .clearing-filter-project,
  .clearing-filter-status,
  .clearing-mobile-case-picker { width: 100%; }
  .clearing-mobile-case-picker { display: grid; }
  .clearing-toolbar-hint { display: none; }
  .clearing-mobile-cards { display: grid; gap: var(--jg-space-sm); padding: var(--jg-space-sm); }
  .compact-items { display: grid; gap: var(--jg-space-sm); }
}
</style>
