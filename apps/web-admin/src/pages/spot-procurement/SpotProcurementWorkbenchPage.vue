<script setup lang="ts">
import { canPerform, type SpotProcurementStatus } from "@jiangkong/shared-domain";
import type { TableSort } from "tdesign-vue-next";
import { toastSuccess } from "../../lib/feedback-toast";
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref, toRef, watch } from "vue";
import {
  formatCentsBigIntYuan,
  sumDisplayAmounts
} from "../../lib/ledger-totals";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import { createPinyinSelectFilter } from "../../lib/pinyin-match";
import { useAuthStore } from "../../auth/auth.store";
import {
  createDebouncedRecoverySaver,
  isLocalBusinessFormConflictError,
  LocalBusinessFormConflictError,
  localBusinessForm
} from "../../lib/local-business-form";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { centsTextToYuanText, formatCentsDisplay } from "../../lib/money";
import { formatBeijingDate, formatBeijingDateTime } from "../../lib/date-display";
import JgFileUploader, { type JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import { onBeforeRouteLeave, useRoute, useRouter } from "vue-router";
import SpotProcurementPaymentTabPanel from "./components/SpotProcurementPaymentTabPanel.vue";
import { formatUnknownApiError } from "../../api/error-message";
import { downloadSpotProcurementLedger } from "../../api/spot-procurement.api";
import { fetchProjects } from "../../api/core-flow-read.api";
import {
  createSpotProcurementDraft,
  updateSpotProcurementDraft,
  type SpotProcurementWriteReadModel,
  fetchSpotProcurementApplicationTextSuggestions,
  fetchSpotProcurementApplicationDefinitions,
  fetchSpotProcurementCapabilities,
  fetchSpotProcurementDetail,
  fetchSpotProcurementCreateProjectOptions,
  fetchSpotProcurements,
  uploadSpotProcurementCreateFile,
  type SpotProcurementAttachmentPayload,
  type SpotProcurementApplicationTextSuggestionReadModel,
  type SpotProcurementApplicationDefinitionsReadModel,
  type SpotProcurementCapabilitiesReadModel,
  type SpotProcurementCreateProjectOptionReadModel,
  type SpotProcurementListItemReadModel,
  type SpotProcurementRealPaymentSummaryReadModel
} from "../../api/spot-procurement.api";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import BatchSelectionActionBar from "../../components/BatchSelectionActionBar.vue";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import ProcurementBusinessNav from "./components/ProcurementBusinessNav.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgFilterBar from "../../components/JgFilterBar.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import { appendUpcomingTurnMobileText } from "../../components/jg-pending-handler.helpers";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import LedgerExportDialog from "../../components/LedgerExportDialog.vue";
import { resolveSpotProcurementLegacySupplier } from "./spot-procurement-workbench.config";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import {
  SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY,
  SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY,
  spotProcurementQuotationFileError,
  spotProcurementReferencePhotoFileError
} from "../../components/file-upload-policy.config";
import type { ProcurementLineDraft } from "./components/ProcurementLineEditor.vue";
const ProcurementLineEditor = defineAsyncComponent(() => import("./components/ProcurementLineEditor.vue"));
import ProcurementStatusSummary from "./components/ProcurementStatusSummary.vue";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";

const route = useRoute();
const router = useRouter();
const activeWorkbenchTab = computed(() =>
  route.query.tab === "payments" ? "payments" : "requests"
);
const auth = useAuthStore();
const canCreateSpotProcurement = computed(() =>
  canPerform("spot_procurement.create", [
    ...(auth.user?.roleKeys ?? []),
    ...(auth.user?.globalRoleKeys ?? [])
  ])
);
const isCompact = useCompactViewport();
const quotationPicker = ref<InstanceType<typeof JgFileUploader>>();
const photoPicker = ref<InstanceType<typeof JgFileUploader>>();
const localDraftId = ref<string>(crypto.randomUUID());
const recoveryMessage = ref("");
const submissionUncertain = ref(false);
const loading = ref(false);
const loadError = ref("");
const referenceError = ref("");
const rows = ref<SpotProcurementListItemReadModel[]>([]);
const listMeta = ref({ page: 1, pageSize: 20, total: 0, totalPages: 0 });
const serverStatistics = ref({ total: 0, byStatus: {} as Record<string, number> });
const projects = ref<SpotProcurementCreateProjectOptionReadModel[]>([]);
const creatableProjects = ref<SpotProcurementCreateProjectOptionReadModel[]>([]);
const applicationTextSuggestions = ref<
  SpotProcurementApplicationTextSuggestionReadModel[]
>([]);
const capabilities = ref<SpotProcurementCapabilitiesReadModel | null>(null);
const entryDefinitions = ref<SpotProcurementApplicationDefinitionsReadModel | null>(null);
const capabilityBusy = ref(false);
const createVisible = ref(false);
const createBusy = ref(false);
const createRedirectToSubmit = ref(false);
const createError = ref("");
const createFieldTouched = reactive({
  projectId: false,
  estimatedTotalAmount: false
});
const pinyinSelectFilter = createPinyinSelectFilter();
const createProjectFieldError = computed(() =>
  createFieldTouched.projectId && !createForm.projectId ? "请选择项目后再保存或提交审批。" : ""
);
const createAmountFieldError = computed(() => {
  if (!createFieldTouched.estimatedTotalAmount) return "";
  const raw = createForm.estimatedTotalAmount?.trim() ?? "";
  if (!raw) return "";
  const validFormat = /^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/u.test(raw);
  const integerDigits = raw.split(".", 1)[0]?.length ?? 0;
  return validFormat && integerDigits <= 20
    ? ""
    : "预计总金额格式不正确，请填写非负数字（最多四位小数）或留空。";
});
type SavedRequestDraft = {id: string; versionId: string; revision: number};
const savedRequestDraft = ref<SavedRequestDraft | undefined>();
const createSaveStatus = ref("");
const createEditorPending = ref(false);
const createEditorBuffered = ref(false);
const createCloseConfirm = ref(false);
const createLineEditorRef = ref<{ commitActiveEdit?: () => Promise<void> }>();
function cleanDepartmentText(value?: string | null): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed === "未分配部门" || trimmed === "未分配") return "";
  return trimmed;
}
const visibleApplicationTextSuggestions = computed(() =>
  applicationTextSuggestions.value
    .map((suggestion) => {
      const department = cleanDepartmentText(suggestion.applicationDepartment);
      const name = (suggestion.applicationName ?? "").trim();
      const label = [department, name].filter(Boolean).join(" · ");
      return { ...suggestion, cleanDepartment: department, cleanName: name, label };
    })
    .filter((suggestion) => Boolean(suggestion.label))
);
const hasUnsavedCreate = computed(() => createEditorBuffered.value || submissionUncertain.value ||
  quotationFiles.value.length > 0 || referencePhotoFiles.value.length > 0 ||
  (savedRequestDraft.value ? JSON.stringify(createForm) !== savedCreateSignature :
    createForm.lines.some(row => ["materialName", "specification", "unit", "quantity", "estimatedUnitPrice", "estimatedAmount", "note"].some(key => row[key]?.trim())) ||
    [cleanDepartmentText(createForm.applicationDepartment), createForm.applicationName, createForm.requestedArrivalAt, createForm.estimatedTotalAmount, createForm.reason, createForm.note].some(value => value.trim())));
function createEditorInput(state: {pending: boolean; edited: boolean}) {
  createEditorPending.value = state.pending;
  createEditorBuffered.value = state.pending && (createEditorBuffered.value || state.edited);
  if (!createEditorBuffered.value) queueCreateSave();
}
function closeCreate() {
  if (createBusy.value) return;
  clearTimeout(createSaveTimer);
  if (hasUnsavedCreate.value) createCloseConfirm.value = true;
  else createVisible.value = false;
}
function cleanupUncommittedCreateAttachments() {
  for (const item of [...quotationFiles.value, ...referencePhotoFiles.value]) {
    if (item.uploadedInSession && item.fileId) {
      item.uploadedInSession = false;
      void discardUnlinkedPrivateFileWithCapability(item.fileId);
    }
  }
}
function discardCreate() {
  clearTimeout(createSaveTimer);
  recoverySaver.cancel();
  cleanupUncommittedCreateAttachments();
  try {
    recovery?.complete();
  } catch {
    // Best-effort cleanup when local storage is unavailable.
  }
  recoveryReady.value = false;
  recovery = undefined;
  submissionUncertain.value = false;
  localDraftId.value = crypto.randomUUID();
  createCloseConfirm.value = false;
  createVisible.value = false;
  createEditorPending.value = false;
  createEditorBuffered.value = false;
  resetCreateForm();
}
function keepCreate() {createCloseConfirm.value = false; queueCreateSave();}
function beforeCreateUnload(event: BeforeUnloadEvent) {
  recoverySaver.flush(false);
  if (createVisible.value && hasUnsavedCreate.value) {event.preventDefault(); event.returnValue = "";}
}
function handleCreatePageHide() {
  recoverySaver.flush(false);
}
onMounted(() => {
  if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", beforeCreateUnload);
    window.addEventListener("pagehide", handleCreatePageHide);
  }
});
onBeforeUnmount(() => {
  cleanupUncommittedCreateAttachments();
  recoverySaver.flush(false);
  if (typeof window !== "undefined") {
    window.removeEventListener("beforeunload", beforeCreateUnload);
    window.removeEventListener("pagehide", handleCreatePageHide);
  }
});
onBeforeRouteLeave(() => {
  if (!createVisible.value || !hasUnsavedCreate.value) return true;
  createError.value = "当前填写尚未保存，请先确认单元格并保存，或关闭填写窗口后再离开";
  return false;
});
let createSaveTimer: ReturnType<typeof setTimeout> | undefined;
let savedCreateSignature = "";
function queueCreateSave() {
  clearTimeout(createSaveTimer);
  if (createEditorBuffered.value || createCloseConfirm.value || !createVisible.value || !recoveryReady.value || submissionUncertain.value) return;
  createSaveStatus.value = hasUnsavedCreate.value
    ? "已暂存本机，点击「保存草稿」后保存到系统"
    : "";
}
onBeforeUnmount(() => clearTimeout(createSaveTimer));

const quotationFiles = ref<JgUploaderFileItem[]>([]);
const referencePhotoFiles = ref<JgUploaderFileItem[]>([]);
const attachmentsUploading = computed(
  () =>
    quotationFiles.value.some((item) => item.uploadState === "uploading") ||
    referencePhotoFiles.value.some((item) => item.uploadState === "uploading")
);
let capabilityRequestId = 0;
let workbenchRequestId = 0;
let createOpenGeneration = 0;
let creationRequestStarted = false;

const filters = reactive({
  projectId: "",
  status: "" as SpotProcurementStatus | "",
  keyword: "",
  dateFrom: "",
  dateTo: "",
  view: "active" as "active" | "ended"
});
const syncedSpotPage = computed({
  get: () => listMeta.value.page,
  set: (value: number) => {
    listMeta.value.page = value;
  }
});
useUrlQuerySync({
  route,
  router,
  fields: {
    view: {
      type: "enum",
      state: toRef(filters, "view"),
      allowed: ["active", "ended"],
      defaultValue: "active",
      debounceMs: 0
    },
    projectId: { type: "string", state: toRef(filters, "projectId"), debounceMs: 0 },
    status: { type: "string", state: toRef(filters, "status"), debounceMs: 0 },
    q: { type: "string", state: toRef(filters, "keyword") },
    page: { type: "page", state: syncedSpotPage }
  },
  onExternalSync: () => {
    void loadWorkbench(listMeta.value.page);
  }
});
const selectedMap = ref<Map<string, SpotProcurementListItemReadModel>>(new Map());
const selectedRows = computed(() => [...selectedMap.value.values()]);
const selectedCount = computed(() => selectedRows.value.length);

function rowSelectionDisabledReason(row: SpotProcurementListItemReadModel): string | null {
  if (selectedMap.value.has(row.id)) return null;
  if (row.canAdvanceReimburse === false) {
    return row.advanceReimburseBlockedReason || "当前零星采购不可合并报销";
  }
  if (row.canAdvanceReimburse === undefined && row.status !== "approved_in_progress") {
    return "仅办理中的零星采购可发起垫付报销";
  }
  if (selectedMap.value.size >= 20) {
    return "单次最多合并 20 张采购单";
  }
  const anchor = selectedRows.value[0];
  if (anchor && anchor.project.id !== row.project.id) {
    return "不同项目不可合并";
  }
  return null;
}

function toggleRowSelection(row: SpotProcurementListItemReadModel, checked: boolean) {
  const next = new Map(selectedMap.value);
  if (!checked) {
    next.delete(row.id);
    selectedMap.value = next;
    return;
  }
  if (rowSelectionDisabledReason(row)) return;
  next.set(row.id, row);
  selectedMap.value = next;
}

function clearSelection() {
  if (selectedMap.value.size === 0) return;
  selectedMap.value = new Map();
}

const selectionSummaryText = computed(() => {
  if (selectedRows.value.length === 0) return "";
  const anchor = selectedRows.value[0]!;
  return `${anchor.project.code} · ${anchor.project.name}`;
});

function startMergedReimbursement() {
  if (selectedRows.value.length === 0) return;
  const anchor = selectedRows.value[0]!;
  const ids = selectedRows.value.map((row) => row.id);
  void router.push({
    path: "/费用与报销工作台/新建",
    query: {
      spotProcurementIds: ids.join(","),
      projectId: anchor.project.id
    }
  });
}

watch(activeWorkbenchTab, (tab) => {
  if (tab !== "requests") clearSelection();
});
watch(
  [() => filters.projectId, () => filters.status, () => filters.view, () => filters.dateFrom, () => filters.dateTo],
  () => {
    clearSelection();
  }
);

const CENTS_INT_TEXT_PATTERN = /^-?\d+$/u;

function safeCentsToYuanText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return CENTS_INT_TEXT_PATTERN.test(trimmed) ? centsTextToYuanText(trimmed) : null;
}

const spotPageFootData = computed(() => {
  if (!rows.value.length) return [];
  const amounts = rows.value.map((row) =>
    row.requestProtocolVersion === 2
      ? row.estimatedTotalAmount == null
        ? null
        : String(row.estimatedTotalAmount)
      : safeCentsToYuanText(row.approvedAmountCents)
  );
  const { totalCents, count } = sumDisplayAmounts(amounts);
  const firstColKey = String(
    columns.value.find((col) => col.colKey !== "selection")?.colKey ?? "code"
  );
  return [
    {
      [firstColKey]: `本页合计（${rows.value.length} 笔）`,
      estimatedAmount: count > 0 ? formatCentsBigIntYuan(totalCents) : "—"
    }
  ];
});
const advancedFiltersOpen = ref(false);
const showExport = ref(false);
const exporting = ref(false);
const exportError = ref("");

const createForm = reactive({
  projectId: "",
  applicationDepartment: "",
  applicationName: "",
  requestedArrivalAt: "",
  estimatedTotalAmount: "",
  reason: "",
  note: "",
  lines: [blankLine()] as ProcurementLineDraft[]
});
const recoveryReady = ref(false);
const recoveryConflict = ref(false);
let recoveryOwner = "";
let recovery: ReturnType<typeof localBusinessForm<{ form: typeof createForm; id: string; uncertain: boolean; serverDraft?: SavedRequestDraft }>> | undefined;
function writeRecoveryNow() {
  if (!recoveryReady.value || !recovery) return false;
  try {
    recovery.save({ form: createForm, id: localDraftId.value, uncertain: submissionUncertain.value, serverDraft: savedRequestDraft.value });
    recoveryConflict.value = false;
    recoveryMessage.value = hasUnsavedCreate.value
      ? "填写已暂存本机，保存草稿后才能在其他设备继续。"
      : "";
    return true;
  } catch (saveError) {
    if (isLocalBusinessFormConflictError(saveError)) {
      recoveryConflict.value = true;
      recoveryMessage.value =
        "检测到另一页面已更新过本机暂存，当前填写未被覆盖。请核对原页面，或确认以当前页面继续保存。";
    } else {
      recoveryMessage.value = "本机暂存失败，请保留当前页面并检查浏览器存储。";
    }
    return false;
  }
}

function adoptCurrentRecovery() {
  if (!recovery || createBusy.value) return;
  try {
    recovery.takeover({
      form: createForm,
      id: localDraftId.value,
      uncertain: submissionUncertain.value,
      serverDraft: savedRequestDraft.value
    });
    recoveryConflict.value = false;
    createError.value = "";
    recoveryMessage.value = "已忽略旧暂存并以当前页面继续暂存，现在可以正常保存草稿。";
  } catch {
    recoveryMessage.value = "本机暂存失败，请保留当前页面并检查浏览器存储。";
  }
}
const recoverySaver = createDebouncedRecoverySaver(writeRecoveryNow, 350);
function persistRecovery() {
  return recoverySaver.flush(true);
}
function schedulePersistRecovery() {
  if (!recoveryReady.value || !recovery) return;
  recoverySaver.schedule();
}
watch(createForm, schedulePersistRecovery, { deep: true });
const projectLockedByAttachments = computed(() => Boolean(savedRequestDraft.value) || createBusy.value || attachmentsUploading.value || quotationFiles.value.length > 0 || referencePhotoFiles.value.length > 0);

const DEFAULT_SPOT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const SPOT_COLUMNS: JgLedgerColumnDefinition<SpotProcurementListItemReadModel>[] = [
  { key: "selection", label: "选单", required: true, fixed: "left", defaultWidth: 60, minWidth: 60, align: "center", cellRole: "short", resizable: false },
  { key: "code", label: "采购编号", required: true, fixed: "left", defaultWidth: 164, minWidth: 144, cellRole: "code" },
  { key: "project", label: "项目", required: true, defaultWidth: 210, minWidth: 160, cellRole: "full-name" },
  { key: "participants", label: "申请人 / 采购人", required: true, defaultWidth: 156, minWidth: 130, cellRole: "full-name" },
  { key: "materialReason", label: "材料与原因摘要", required: true, defaultWidth: 280, minWidth: 200, cellRole: "summary" },
  { key: "estimatedAmount", label: "预计金额（元）", defaultVisible: true, defaultWidth: 148, minWidth: 124, cellRole: "money" },
  { key: "arrival", label: "到位日期", defaultVisible: true, defaultWidth: 128, minWidth: 112, cellRole: "time" },
  { key: "fulfillment", label: "采购待办 / 付款", defaultVisible: true, defaultWidth: 210, minWidth: 170, cellRole: "full-name" },
  { key: "status", label: "状态 / 当前待办人", defaultVisible: true, defaultWidth: 186, minWidth: 148, cellRole: "full-name" },
  { key: "createdAt", label: "提交时间", defaultVisible: true, defaultWidth: 164, minWidth: 148, cellRole: "time", sortable: true },
  { key: "legacySupplier", label: "供应商（历史单据）", defaultVisible: false, defaultWidth: 180, minWidth: 140, cellRole: "full-name" },
  { key: "updatedAt", label: "更新时间", defaultVisible: false, defaultWidth: 164, minWidth: 148, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 96, minWidth: 88, cellRole: "actions", resizable: false }
];

const tablePrefs = useTablePreferences<SpotProcurementListItemReadModel>({
  pageId: "spot-procurement-ledger",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: SPOT_COLUMNS,
  defaultSort: DEFAULT_SPOT_SORT
});

if (tablePrefs.query.value && !filters.keyword) {
  filters.keyword = tablePrefs.query.value;
}

const tableSort = tablePrefs.sort;
const columns = tablePrefs.resolvedColumns;
let lastEffectiveSort: PersonalTableSort = tableSort.value
  ? { ...tableSort.value }
  : { ...DEFAULT_SPOT_SORT };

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

function resolveNextSpotSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? DEFAULT_SPOT_SORT;
  if (prev.key === DEFAULT_SPOT_SORT.key && prev.direction === "desc") {
    return { key: DEFAULT_SPOT_SORT.key, direction: "asc" };
  }
  return { ...DEFAULT_SPOT_SORT };
}

const exportColumnOptions = computed(() =>
  tablePrefs.columnSettingsOptions.value
    .filter((column) => column.key !== "selection" && column.key !== "operation")
    .map((column) => ({
      key: column.key,
      label: column.label,
      required: Boolean(column.required)
    }))
);

const exportVisibleColumnKeys = computed(() =>
  tablePrefs.visibleColumnKeys.value.filter(
    (key) => key !== "selection" && key !== "operation"
  )
);
const exportFilters = computed(() => {
  const filtersValue: Array<{ label: string; value: string }> = [];
  const project = projectOptions.value.find((option) => option.value === filters.projectId);
  if (project && project.value) filtersValue.push({ label: "项目", value: project.label });
  if (filters.view !== "active") filtersValue.push({ label: "生命周期", value: filters.view === "ended" ? "已放弃草稿" : "办理中记录" });
  if (filters.status) filtersValue.push({ label: "采购状态", value: statusOptions.find((option) => option.value === filters.status)?.label ?? sanitizeLedgerDisplayText(filters.status, "已选状态") });
  if (filters.dateFrom) filtersValue.push({ label: "开始日期", value: filters.dateFrom });
  if (filters.dateTo) filtersValue.push({ label: "结束日期", value: filters.dateTo });
  if (filters.keyword.trim()) filtersValue.push({ label: "关键词", value: filters.keyword.trim() });
  return filtersValue;
});

const statusOptions = [
  { label: "全部状态", value: "" },
  { label: "草稿", value: "draft" },
  { label: "审批中", value: "approval_pending" },
  { label: "办理中", value: "approved_in_progress" },
  { label: "已完成", value: "closed" },
  { label: "异常终止", value: "abnormally_terminated" },
  { label: "已放弃", value: "abandoned" },
  { label: "已撤销", value: "voided" }
];
const visibleStatusOptions = computed(() =>
  filters.view === "ended"
    ? statusOptions.filter((option) => !option.value || option.value === "abandoned")
    : statusOptions.filter((option) => option.value !== "abandoned")
);

const projectOptions = computed(() => [
  { label: "全部项目", value: "" },
  ...projects.value.map((project) => ({
    label: `${project.code} · ${project.name}`,
    value: project.id
  }))
]);

const createProjectOptions = computed(() =>
  creatableProjects.value.map((project) => ({
    label: `${project.code} · ${project.name}`,
    value: project.id
  }))
);

const summary = computed(() => {
  if (loading.value && !rows.value.length) {
    return { total: null, draft: null, pending: null, inProgress: null, closed: null };
  }
  return {
    total: serverStatistics.value.total,
    draft: countStatus("draft"),
    pending: countStatus("approval_pending"),
    inProgress: countStatus("approved_in_progress"),
    closed: countStatus("closed")
  };
});

const createHardDisabledReason = computed(() => {
  if (!recoveryReady.value) return "正在恢复本机填写，请稍候。";
  if (submissionUncertain.value) return "上次保存结果待确认，请关闭窗口，到采购台账核对本次草稿，确认前不要重复创建。";
  if (attachmentsUploading.value) return "附件正在上传，请等待上传完成后保存。";
  if (capabilityBusy.value) return "正在核对该项目的发起权限。";
  if (!createForm.projectId) return "请选择项目。";
  if (!capabilities.value?.enabled) {
    return capabilities.value?.unavailableReason ?? "该项目尚未开放零星采购。";
  }
  if (!capabilities.value.canCreate) {
    return capabilities.value.unavailableReason ?? "当前账号无权在该项目新建零星采购。";
  }
  if (!entryDefinitions.value) return "零采填写定义尚未读取完成。";
  return "";
});

const createDisabledReason = computed(() => {
  if (createHardDisabledReason.value) return createHardDisabledReason.value;
  if (!createForm.lines.length) return "请至少填写一条材料明细。";
  for (const [index, line] of createForm.lines.entries()) {
    const rowNumber = index + 1;
    if (!line.materialName.trim()) return `第 ${rowNumber} 行请填写材料名称。`;
    if (line.quantity.trim() && !isQuantity(line.quantity)) return `第 ${rowNumber} 行数量必须大于 0，最多4位小数。`;
  }
  return "";
});

const createSaveButtonDisabled = computed(() =>
  createBusy.value || Boolean(createEditorPending.value ? createHardDisabledReason.value : createDisabledReason.value)
);

watch([createForm, entryDefinitions], queueCreateSave, {deep: true, flush: "post"});

function blankLine(): ProcurementLineDraft {
  return {
    clientRowKey: crypto.randomUUID(),
    materialName: "",
    specification: "",
    unit: "",
    quantity: "",
    note: ""
  };
}

function isQuantity(value: string) {
  return /^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/.test(value.trim()) && Number(value) > 0;
}

function countStatus(status: SpotProcurementStatus) {
  return serverStatistics.value.byStatus[status] ?? 0;
}

function statusTheme(status: SpotProcurementStatus) {
  if (status === "closed") return "success" as const;
  if (["voided", "abandoned", "abnormally_terminated"].includes(status)) return "danger" as const;
  if (status === "approval_pending") return "warning" as const;
  if (status === "approved_in_progress") return "primary" as const;
  return "default" as const;
}

function arrivalDateText(row: SpotProcurementListItemReadModel) {
  if (row.form !== "real_application") {
    return "历史单据";
  }
  if (!row.requestedArrivalAt) {
    return "未指定";
  }
  return formatBeijingDate(row.requestedArrivalAt, "未指定");
}

function paymentLabel(row: SpotProcurementListItemReadModel) {
  if (!isRealPaymentSummary(row.payment)) return "历史单据待迁移";
  if (row.payment.approvalAmountCents === null) return "付款金额待确定";
  return row.payment.statusLabel;
}

function formatDateTime(value: string | null | undefined) {
  return formatBeijingDateTime(value, { emptyText: "—" });
}

function isRealPaymentSummary(
  value: SpotProcurementListItemReadModel["payment"]
): value is SpotProcurementRealPaymentSummaryReadModel {
  return "approvalAmountCents" in value;
}

function canFillPaymentDraft(row: SpotProcurementListItemReadModel) {
  return (
    row.status === "approved_in_progress" &&
    isRealPaymentSummary(row.payment) &&
    row.payment.paymentId !== null &&
    ["pending_determination", "draft"].includes(row.payment.status)
  );
}

function paymentDetailUrl(paymentId: string) {
  return `/零星材料付款/${encodeURIComponent(paymentId)}?tab=current`;
}

function openDetail(procurementId: string) {
  void router.push(`/零星采购/${encodeURIComponent(procurementId)}`);
}

async function loadWorkbench(page = 1) {
  const requestId = ++workbenchRequestId;
  loading.value = true;
  loadError.value = "";
  try {
    const result = await fetchSpotProcurements({
      projectId: filters.projectId || undefined,
      status: filters.status || undefined,
      keyword: filters.keyword.trim() || undefined,
      dateFrom: filters.dateFrom || undefined,
      dateTo: filters.dateTo || undefined,
      view: filters.view,
      sort: tableSort.value
        ? `${tableSort.value.key}:${tableSort.value.direction}`
        : undefined,
      page,
      pageSize: listMeta.value.pageSize
    });
    if (requestId !== workbenchRequestId) return;
    rows.value = result.items;
    listMeta.value = result.pagination;
    serverStatistics.value = result.statistics;
  } catch (error) {
    if (requestId !== workbenchRequestId) return;
    loadError.value = formatUnknownApiError(error, "零星采购工作台读取失败");
  } finally {
    if (requestId === workbenchRequestId) loading.value = false;
  }
}

async function loadReferenceData() {
  referenceError.value = "";
  try {
    const [visible, creatable] = await Promise.all([fetchProjects(), fetchSpotProcurementCreateProjectOptions()]);
    projects.value = visible;
    creatableProjects.value = creatable;
  } catch (error) {
    referenceError.value = formatUnknownApiError(error, "零星采购项目读取失败");
  }
}

function resetFilters() {
  filters.projectId = "";
  filters.status = "";
  filters.keyword = "";
  filters.dateFrom = "";
  filters.dateTo = "";
  filters.view = "active";
  tablePrefs.setQuery("");
  tablePrefs.setSort({ ...DEFAULT_SPOT_SORT });
  lastEffectiveSort = { ...DEFAULT_SPOT_SORT };
  clearSelection();
  void loadWorkbench(1);
}

function searchByKeyword() {
  tablePrefs.setQuery(filters.keyword);
  clearSelection();
  void loadWorkbench(1);
}

function onSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextSpotSort(parseSortContext(context), lastEffectiveSort);
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tableSort.value ? { ...tableSort.value } : { ...DEFAULT_SPOT_SORT };
  void loadWorkbench(1);
}

function onResetPreferences() {
  lastEffectiveSort = tableSort.value ? { ...tableSort.value } : { ...DEFAULT_SPOT_SORT };
  void loadWorkbench(1);
}

async function confirmExport() {
  exporting.value = true;
  exportError.value = "";
  try {
    await downloadSpotProcurementLedger({
      projectId: filters.projectId || undefined,
      status: filters.status || undefined,
      keyword: filters.keyword.trim() || undefined,
      dateFrom: filters.dateFrom || undefined,
      dateTo: filters.dateTo || undefined,
      view: filters.view,
      sort: tableSort.value
        ? `${tableSort.value.key}:${tableSort.value.direction}`
        : undefined,
      columns: exportVisibleColumnKeys.value.join(",")
    });
    showExport.value = false;
  } catch (cause) {
    exportError.value = formatUnknownApiError(cause, "导出零星采购台账失败");
  } finally {
    exporting.value = false;
  }
}

function changePage(page: number) {
  void loadWorkbench(page);
}

function changeLifecycleView() {
  filters.status = "";
  clearSelection();
  void loadWorkbench(1);
}

async function openCreate() {
  if (!canCreateSpotProcurement.value) return;
  const generation = ++createOpenGeneration;
  createEditorPending.value = false;
  createEditorBuffered.value = false;
  createCloseConfirm.value = false;
  const owner = auth.user?.id ?? "";
  recoverySaver.cancel();
  recoveryReady.value = false;
  recovery = undefined;
  recoveryOwner = owner;
  resetCreateForm();
  localDraftId.value = crypto.randomUUID();
  submissionUncertain.value = false;
  recoveryConflict.value = false;
  recoveryMessage.value = "";
  createError.value = "";
  createVisible.value = true;
  if (!creatableProjects.value.length) await loadReferenceData();
  if (generation !== createOpenGeneration || !owner || auth.user?.id !== owner || !createVisible.value) return;
  const current = localBusinessForm<{ form: typeof createForm; id: string; uncertain: boolean; serverDraft?: SavedRequestDraft }>(localStorage, owner, "spot-procurement-create");
  recovery = current;
  try {
    // Opening another tab participates in the same lock as staging originals.
    // A completed record starts an empty form; old window memory is never reused.
    await current.resume(async (saved) => {
      if (generation !== createOpenGeneration || current !== recovery || auth.user?.id !== owner || !createVisible.value) return;
      if (saved) {
        Object.assign(createForm, saved.form);
        createForm.lines = (createForm.lines?.length ? createForm.lines : [blankLine()]).map((row) => ({
          ...row,
          clientRowKey: row.clientRowKey || crypto.randomUUID()
        }));
        createForm.applicationDepartment = cleanDepartmentText(createForm.applicationDepartment);
        localDraftId.value = saved.id;
        submissionUncertain.value = saved.uncertain;
        savedRequestDraft.value = saved.serverDraft;
      }
      if (!createForm.projectId) createForm.projectId = creatableProjects.value.some((project) => project.id === filters.projectId)
        ? filters.projectId : creatableProjects.value.length === 1 ? creatableProjects.value[0]!.id : "";
      recoveryReady.value = true;
      if (!persistRecovery()) { recoveryReady.value = false; throw new Error("本机填写尚未恢复，请保留原页面，关闭本窗口后重试。"); }
    });
    if (!recoveryReady.value || current !== recovery) return;
    if (createForm.projectId) await Promise.all([
      loadCapabilities(createForm.projectId), loadEntryDefinitions(createForm.projectId), loadApplicationTextSuggestions(createForm.projectId)
    ]);
  } catch (cause) { if (generation === createOpenGeneration) createError.value = formatUnknownApiError(cause, "无法恢复本机填写，请保留原页面，关闭本窗口后重试。"); }
}

async function handleCreateProjectChange(value: unknown) {
  if (value !== createForm.projectId && projectLockedByAttachments.value) {
    createError.value = "本项目已有附件或正在恢复附件，请先保存本项目草稿，或明确移除附件后再切换项目。";
    return;
  }
  createForm.projectId = typeof value === "string" ? value : "";
  capabilities.value = null;
  entryDefinitions.value = null;
  applicationTextSuggestions.value = [];
  if (createForm.projectId) {
    await Promise.all([
      loadCapabilities(createForm.projectId),
      loadEntryDefinitions(createForm.projectId),
      loadApplicationTextSuggestions(createForm.projectId)
    ]);
  }
}

async function loadEntryDefinitions(projectId: string) {
  try {
    const result = await fetchSpotProcurementApplicationDefinitions(projectId);
    if (projectId === createForm.projectId) entryDefinitions.value = result;
  } catch (error) {
    if (projectId === createForm.projectId) {
      entryDefinitions.value = null;
      createError.value = formatUnknownApiError(error, "零采填写定义读取失败");
    }
  }
}

async function loadApplicationTextSuggestions(projectId: string) {
  try {
    const suggestions = await fetchSpotProcurementApplicationTextSuggestions(projectId);
    if (projectId === createForm.projectId) applicationTextSuggestions.value = suggestions;
  } catch {
    if (projectId === createForm.projectId) applicationTextSuggestions.value = [];
  }
}

function applyApplicationTextSuggestion(
  suggestion: SpotProcurementApplicationTextSuggestionReadModel
) {
  createForm.applicationDepartment = cleanDepartmentText(suggestion.applicationDepartment);
  createForm.applicationName = suggestion.applicationName;
}

async function loadCapabilities(projectId: string) {
  const requestId = ++capabilityRequestId;
  capabilityBusy.value = true;
  createError.value = "";
  try {
    const result = await fetchSpotProcurementCapabilities(projectId);
    if (requestId !== capabilityRequestId || projectId !== createForm.projectId) return;
    capabilities.value = result;
  } catch (error) {
    if (requestId !== capabilityRequestId) return;
    capabilities.value = null;
    createError.value = formatUnknownApiError(error, "项目发起权限读取失败");
  } finally {
    if (requestId === capabilityRequestId) capabilityBusy.value = false;
  }
}

function saveDraft(redirectToSubmit = false) {
  createFieldTouched.projectId = true;
  createFieldTouched.estimatedTotalAmount = true;
  if (createAmountFieldError.value) {
    createError.value = createAmountFieldError.value;
    return;
  }
  return persistDraft(false, redirectToSubmit === true);
}

async function persistDraft(automatic: boolean, redirectToSubmit = false) {
  if (!automatic) {
    await createLineEditorRef.value?.commitActiveEdit?.();
  }
  await nextTick();
  createEditorPending.value = false;
  createEditorBuffered.value = false;
  const requestedSignature = JSON.stringify(createForm);
  clearTimeout(createSaveTimer);
  if (createBusy.value) return;
  if (createDisabledReason.value) {
    createError.value = createDisabledReason.value;
    return;
  }
  createBusy.value = true;
  createRedirectToSubmit.value = !automatic && redirectToSubmit;
  createSaveStatus.value = "保存中";
  createError.value = "";
  creationRequestStarted = false;
  try {
    const current = recovery;
    if (!current) throw new Error("本机草稿尚未就绪，请保留填写并重新登录后再试。");
    await current.submit(async () => {
    if (auth.user?.id !== recoveryOwner || current !== recovery) throw new Error("登录或草稿状态已变化，本次未提交，请重新打开填写窗口。");
    if (attachmentsUploading.value) throw new Error("附件正在上传，请等待上传完成后保存。");
    if (
      quotationFiles.value.some((item) => item.uploadState === "failed") ||
      referencePhotoFiles.value.some((item) => item.uploadState === "failed")
    ) {
      throw new Error("有附件上传失败，请先重试或移除失败项后再保存。");
    }
    const submittedForm = JSON.parse(JSON.stringify(createForm)) as typeof createForm;
    const submittedQuotes = [...quotationFiles.value];
    const submittedPhotos = [...referencePhotoFiles.value];
    const projectId = requiredText(submittedForm.projectId, "项目");
    const attachments: SpotProcurementAttachmentPayload[] = [];
    for (const item of submittedQuotes) {
      let fileId = item.fileId;
      if (!fileId && item.localFile instanceof File) {
        assertQuotationFile(item.localFile);
        const uploaded = await uploadSpotProcurementCreateFileWithCapability(
          projectId,
          item.localFile
        );
        fileId = uploaded.id;
        item.fileId = fileId;
      }
      if (fileId) {
        attachments.push({ fileId, category: "merchant_quote" });
      }
    }
    for (const item of submittedPhotos) {
      let fileId = item.fileId;
      if (!fileId && item.localFile instanceof File) {
        assertReferencePhotoFile(item.localFile);
        const uploaded = await uploadSpotProcurementCreateFileWithCapability(
          projectId,
          item.localFile
        );
        fileId = uploaded.id;
        item.fileId = fileId;
      }
      if (fileId) {
        attachments.push({ fileId, category: "reference_photo" });
      }
    }
    submissionUncertain.value = true;
    if (!persistRecovery()) {
      submissionUncertain.value = false;
      if (recoveryConflict.value) {
        throw new LocalBusinessFormConflictError(
          "另一页面已更新这份草稿，当前没有重复提交。请核对原页面，或点击上方「忽略旧暂存，以当前页面继续保存」后再试。"
        );
      }
      throw new Error("本机暂存失败，本次尚未提交。请保留当前页面并检查浏览器存储。");
    }
    const body = {
      entryDefinitionVersions: entryDefinitions.value
        ? {
            application: entryDefinitions.value.application.version,
            line: entryDefinitions.value.line.version
          }
        : undefined,
      applicationDepartment: cleanDepartmentText(submittedForm.applicationDepartment) || undefined,
      applicationName: submittedForm.applicationName.trim() || undefined,
      requestedArrivalAt: submittedForm.requestedArrivalAt || null,
      estimatedTotalAmount: submittedForm.estimatedTotalAmount?.trim() || null,
      reason: submittedForm.reason.trim() || undefined,
      note: optionalText(submittedForm.note),
      lines: submittedForm.lines.map((line) => ({
        materialName: requiredText(line.materialName, "材料名称"),
        specification: optionalText(line.specification) ?? undefined,
        unit: optionalText(line.unit) ?? null,
        quantity: line.quantity.trim() || null,
        estimatedUnitPrice: line.estimatedUnitPrice?.trim() || null,
        estimatedAmount: line.estimatedAmount?.trim() || null,
        note: optionalText(line.note) ?? undefined
      })),
      attachments
    };
    let result: SpotProcurementWriteReadModel;
    if (savedRequestDraft.value) {
      creationRequestStarted = true;
      if (projectId !== createForm.projectId) throw new Error("项目已变化，请保留填写并核对原草稿");
      result = await updateSpotProcurementDraftWithCapability(savedRequestDraft.value.id, {...body, expectedVersionId: savedRequestDraft.value.versionId, expectedDraftRevision: savedRequestDraft.value.revision});
    } else result = await createSpotProcurementDraftWithCapability(projectId, {...body, projectId});
    if (auth.user?.id !== recoveryOwner || current !== recovery) return;
    if (!Number.isSafeInteger(result.draftRevision)) throw new Error("草稿保存回执待核对，请保留当前填写");
    savedRequestDraft.value = {id: result.procurementId, versionId: result.versionId, revision: result.draftRevision!};
    savedCreateSignature = JSON.stringify(submittedForm);
    createSaveStatus.value = automatic ? "已自动保存" : "草稿已保存";
    submissionUncertain.value = false;
    persistRecovery();
    for (const item of [...submittedQuotes, ...submittedPhotos]) {
      item.uploadedInSession = false;
    }
    if (automatic) return;
    recoverySaver.cancel();
    try { recovery?.complete({ form: submittedForm, id: localDraftId.value, uncertain: false }); } catch { /* Business creation is already confirmed. */ }
    recoveryReady.value = false;
    localDraftId.value = crypto.randomUUID();
    submissionUncertain.value = false;
    createVisible.value = false;
    resetCreateForm();
    await toastSuccess(
      redirectToSubmit
        ? `草稿已保存（${result.code}），正在打开详情页供核对并提交审批。`
        : `零星材料采购草稿已保存，采购申请单号为 ${result.code}。`
    );
    await router.push(`/零星采购/${encodeURIComponent(result.procurementId)}`);
    });
  } catch (error) {
    if (isLocalBusinessFormConflictError(error)) {
      recoveryConflict.value = true;
      submissionUncertain.value = false;
    } else {
      const status = (error as { status?: number }).status;
      if (!creationRequestStarted || (status && status >= 400 && status < 500)) { submissionUncertain.value = false; persistRecovery(); }
      if (creationRequestStarted && (status === 409 || !status || status >= 500)) {submissionUncertain.value = true; createSaveStatus.value = "保存结果待核对，请保留当前填写并核对服务器最新内容"; persistRecovery();}
    }
    createError.value = formatUnknownApiError(error, "零星采购草稿保存失败");
    createSaveStatus.value = "保存失败，当前填写保留";
  } finally {
    createBusy.value = false;
    createRedirectToSubmit.value = false;
    if (createVisible.value && !submissionUncertain.value && JSON.stringify(createForm) !== requestedSignature) queueCreateSave();
  }
}

async function createSpotProcurementDraftWithCapability(
  projectId: string,
  body: Parameters<typeof createSpotProcurementDraft>[0]
) {
  const creationCapability = await fetchSpotProcurementCapabilities(projectId);
  const matchesRequestedProject = creationCapability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目坐标已变化，请重新选择后重试");
  const operationAllowed = creationCapability.availableActions.includes("create_spot_procurement");
  if (!operationAllowed) throw new Error("当前项目不可创建零星采购");
  const currentUser = auth.user;
  if (!currentUser) throw new Error("请重新登录后核对填写。");
  const ownerMatches = currentUser.id === recoveryOwner;
  if (!ownerMatches) throw new Error("登录状态已变化，本次未提交，请重新打开填写窗口。");
  creationRequestStarted = true;
  return createSpotProcurementDraft(body);
}

async function updateSpotProcurementDraftWithCapability(procurementId: string, body: Parameters<typeof updateSpotProcurementDraft>[1]) {
  const draftCapability = await fetchSpotProcurementDetail(procurementId);
  const matchesRequestedProcurement = draftCapability.procurement.id === procurementId;
  if (!matchesRequestedProcurement) throw new Error("采购申请已变化，请核对服务器内容");
  const operationAllowed = draftCapability.availableActions.some(action => action.key === "edit_draft" && action.enabled);
  if (!operationAllowed) throw new Error("当前采购草稿不可编辑");
  return updateSpotProcurementDraft(procurementId, body);
}

function finishRecovery() {
  try {
    cleanupUncommittedCreateAttachments();
    recovery?.complete({ form: JSON.parse(JSON.stringify(createForm)), id: localDraftId.value, uncertain: true });
    recoveryReady.value = false;
    createVisible.value = false;
    submissionUncertain.value = false;
    localDraftId.value = crypto.randomUUID();
    resetCreateForm();
  } catch { createError.value = "本机状态尚未保存，请保留当前页面。"; }
}

async function uploadSpotProcurementCreateFileWithCapability(
  projectId: string,
  file: File,
  idempotencyKey?: string
) {
  const uploadCapability = await fetchSpotProcurementCapabilities(projectId);
  const matchesRequestedProject = uploadCapability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目坐标已变化，请重新选择后重试");
  const operationAllowed = uploadCapability.availableActions.includes("create_spot_procurement");
  if (!operationAllowed) throw new Error("当前项目不可上传零星采购附件");
  const currentUser = auth.user;
  if (!currentUser) throw new Error("请重新登录后核对填写。");
  const ownerMatches = currentUser.id === recoveryOwner;
  if (!ownerMatches) throw new Error("登录状态已变化，本次未上传，请重新打开填写窗口。");
  return uploadSpotProcurementCreateFile(projectId, file, file.name, idempotencyKey);
}

async function uploadCreateReferencePhotoFile(
  file: File,
  options: { idempotencyKey: string }
) {
  assertReferencePhotoFile(file);
  const projectId = requiredText(createForm.projectId, "项目");
  const uploaded = await uploadSpotProcurementCreateFileWithCapability(
    projectId,
    file,
    options.idempotencyKey
  );
  return {
    fileId: uploaded.id,
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size
  };
}

async function uploadCreateQuotationFile(
  file: File,
  options: { idempotencyKey: string }
) {
  assertQuotationFile(file);
  const projectId = requiredText(createForm.projectId, "项目");
  const uploaded = await uploadSpotProcurementCreateFileWithCapability(
    projectId,
    file,
    options.idempotencyKey
  );
  return {
    fileId: uploaded.id,
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size
  };
}

function assertQuotationFile(file: File) {
  const error = spotProcurementQuotationFileError(file);
  if (error) throw new Error(error);
}

function assertReferencePhotoFile(file: File) {
  const error = spotProcurementReferencePhotoFileError(file);
  if (error) throw new Error(error);
}

function requiredText(value: string, label: string) {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${label}不能为空`);
  return normalized;
}

function optionalText(value: string) {
  const normalized = value.trim();
  return normalized || null;
}

function resetCreateForm() {
  savedRequestDraft.value = undefined;
  savedCreateSignature = "";
  createSaveStatus.value = "";
  createForm.projectId = "";
  createFieldTouched.projectId = false;
  createFieldTouched.estimatedTotalAmount = false;
  createForm.applicationDepartment = "";
  createForm.applicationName = "";
  createForm.requestedArrivalAt = "";
  createForm.estimatedTotalAmount = "";
  createForm.reason = "";
  createForm.note = "";
  createForm.lines = [blankLine()];
  quotationFiles.value = [];
  referencePhotoFiles.value = [];
  applicationTextSuggestions.value = [];
  capabilities.value = null;
  createError.value = "";
}

const mobilePaymentShortcutIds = computed(() => new Set(rows.value.filter(canFillPaymentDraft).map((row) => row.id)));
const mobileRows = computed(() => rows.value.map((row) => ({
  id: row.id, title: row.receiptWorkbench.materialSummary || "零星材料采购", code: row.code,
  meta: `${row.project.code} · ${row.project.name}`, status: row.statusLabel, tone: statusTheme(row.status),
  facts: [{ label: "申请人", value: row.applicationName ?? row.applicant.name },
    { label: "到位日期", value: arrivalDateText(row) },
    ...(row.requestProtocolVersion === 2 ? [{label: "采购待办", value: row.purchaseTask?.pending ? row.purchaseTask.label : row.statusLabel}] : [{ label: "付款", value: paymentLabel(row) }]),
    {
      label: "当前待办人",
      value: appendUpcomingTurnMobileText(
        (row.currentHandlerNames ?? row.approval?.currentHandlerNames)?.length
          ? (row.currentHandlerNames ?? row.approval?.currentHandlerNames ?? []).join(
              (row.currentHandlerMode ?? row.approval?.currentHandlerMode) === "any" ? " / " : "、"
            )
          : sanitizeLedgerDisplayText(row.approval.currentNodeName || row.statusLabel, "—"),
        {
          myApprovalTurnState: row.myApprovalTurnState ?? row.approval?.myApprovalTurnState,
          nodesAheadCount: row.nodesAheadCount ?? row.approval?.nodesAheadCount,
          myUpcomingNodeName: row.myUpcomingNodeName ?? row.approval?.myUpcomingNodeName
        }
      )
    }],
  nextAction: mobilePaymentShortcutIds.value.has(row.id) ? "填写付款申请" : row.status === "draft" ? "继续填写" : "查看办理进度",
  to: canFillPaymentDraft(row) && isRealPaymentSummary(row.payment) && row.payment.paymentId
    ? paymentDetailUrl(row.payment.paymentId)
    : `/零星采购/${encodeURIComponent(row.id)}`
})));
function openMobileRow(id: string) {
  const row = rows.value.find((item) => item.id === id);
  if (row && canFillPaymentDraft(row) && isRealPaymentSummary(row.payment) && row.payment.paymentId) {
    void router.push(paymentDetailUrl(row.payment.paymentId));
  } else openDetail(id);
}

watch(
  () => filters.keyword,
  (nextKeyword) => {
    tablePrefs.setQuery(nextKeyword);
  }
);
watch(tablePrefs.storageKey, () => {
  lastEffectiveSort = tableSort.value ? { ...tableSort.value } : { ...DEFAULT_SPOT_SORT };
});
function spotMergedReimbursementCount(row: SpotProcurementListItemReadModel): number {
  const extended = row as SpotProcurementListItemReadModel & {
    mergedReimbursements?: unknown[];
  };
  return extended.mergedReimbursements?.length ?? 0;
}

onMounted(() => {
  void Promise.all([loadReferenceData(), loadWorkbench(listMeta.value.page)]);
});
</script>

<template>
  <section class="spot-procurement-workbench jg-responsive-ledger">
    <JgPageHeader title="零星采购工作台">
      <template
        v-if="activeWorkbenchTab === 'requests'"
        #actions
      >
        <t-button
          variant="outline"
          size="small"
          @click="showExport = true"
        >
          导出当前筛选
        </t-button>
        <t-button
          v-if="canCreateSpotProcurement"
          theme="primary"
          size="small"
          @click="openCreate"
        >
          新建采购申请
        </t-button>
      </template>
    </JgPageHeader>

    <BusinessFeedback
      v-if="referenceError"
      state="info"
      title="项目选项暂不可用"
      :description="referenceError"
      action-label="重新读取"
      @action="loadReferenceData"
    />

    <section
      class="jg-ledger-card spot-procurement-ledger"
      aria-labelledby="spot-procurement-table-title"
    >
      <div class="jg-ledger-card__tabs spot-procurement-ledger__head">
        <ProcurementBusinessNav />
        <h2
          id="spot-procurement-table-title"
          class="sr-only"
        >
          采购记录
        </h2>
        <ProcurementStatusSummary
          v-if="activeWorkbenchTab === 'requests'"
          class="spot-procurement-ledger__metrics"
          :total="summary.total"
          :draft="summary.draft"
          :pending="summary.pending"
          :in-progress="summary.inProgress"
          :closed="summary.closed"
          inline
        />
      </div>

      <div
        v-if="activeWorkbenchTab === 'payments'"
        class="spot-procurement-embedded-payments"
      >
        <SpotProcurementPaymentTabPanel />
      </div>

      <template v-else>
      <JgFilterBar
        v-model:keyword="filters.keyword"
        v-model:expanded="advancedFiltersOpen"
        filter-mode="server"
        keyword-placeholder="申请编号、申请人、材料或采购原因"
        keyword-aria-label="关键词"
        :active-filter-count="
          [filters.view !== 'active', Boolean(filters.status), Boolean(filters.dateFrom), Boolean(filters.dateTo)].filter(Boolean).length
        "
        :has-active-filters="
          Boolean(filters.projectId || filters.keyword || filters.status || filters.dateFrom || filters.dateTo || filters.view !== 'active')
        "
        :show-search-button="true"
        :loading="loading"
        @search="searchByKeyword"
        @reset="resetFilters"
      >
        <template #primary>
          <label class="filter-field filter-field--project">
            <span class="sr-only">项目</span>
            <t-select
              v-model="filters.projectId"
              :options="projectOptions"
              filterable
              :filter="pinyinSelectFilter"
              aria-label="按项目筛选"
              placeholder="全部项目（支持拼音）"
            />
          </label>
        </template>
        <template #advanced>
          <label class="filter-field">
            <span>生命周期</span>
            <t-select
              v-model="filters.view"
              aria-label="按生命周期筛选"
              :options="[{ label: '办理中记录', value: 'active' }, { label: '已放弃草稿', value: 'ended' }]"
              @change="changeLifecycleView"
            />
          </label>
          <label class="filter-field">
            <span>采购状态</span>
            <t-select
              v-model="filters.status"
              aria-label="按采购状态筛选"
              :options="visibleStatusOptions"
            />
          </label>
          <label class="filter-field">
            <span>开始日期</span>
            <t-date-picker
              v-model="filters.dateFrom"
              value-type="YYYY-MM-DD"
              aria-label="开始日期"
              clearable
            />
          </label>
          <label class="filter-field">
            <span>结束日期</span>
            <t-date-picker
              v-model="filters.dateTo"
              value-type="YYYY-MM-DD"
              aria-label="结束日期"
              clearable
            />
          </label>
        </template>
      </JgFilterBar>

      <BatchSelectionActionBar
        :selected-count="selectedCount"
        :summary-text="selectionSummaryText"
        primary-label="合并发起报销"
        @clear="clearSelection"
        @primary="startMergedReimbursement"
      />

      <div
        v-if="loading && !rows.length"
        class="spot-procurement-feedback"
      >
        <BusinessFeedback
          state="loading"
          title="正在读取零星采购台账"
          description="系统正在按当前账号的业务可见范围读取记录。"
        />
      </div>
      <div
        v-else-if="loadError"
        class="spot-procurement-feedback"
      >
        <BusinessFeedback
          state="error"
          title="零星采购台账暂不可用"
          :description="loadError"
          action-label="重新加载"
          @action="loadWorkbench(1)"
        />
      </div>

      <template v-else>
        <div
          v-if="isCompact && rows.length"
          class="jg-mobile-record-list spot-procurement-mobile"
        >
          <BusinessMobileCards
            :items="mobileRows"
            :loading="loading"
            @open="openMobileRow"
          >
            <template #selection="{ item }">
              <t-checkbox
                v-if="rows.find((r) => r.id === item.id)"
                :checked="selectedMap.has(item.id)"
                :disabled="Boolean(rowSelectionDisabledReason(rows.find((r) => r.id === item.id)!))"
                :title="rowSelectionDisabledReason(rows.find((r) => r.id === item.id)!) || '选择加入合并报销'"
                @change="(checked: boolean) => toggleRowSelection(rows.find((r) => r.id === item.id)!, checked)"
              />
            </template>
            <template #actions="{ item }">
              <JgBusinessRecordLink
                v-if="mobilePaymentShortcutIds.has(item.id)"
                class="procurement-detail-link"
                business-type="spot_procurement"
                :record-id="item.id"
                label="查看采购详情"
                :new-tab="false"
              />
            </template>
          </BusinessMobileCards>
        </div>
        <div
          v-else-if="rows.length"
          class="jg-desktop-record-list jg-ledger-card__table"
        >
          <JgLedgerTable
            scroll-mode="viewport"
            row-key="id"
            size="small"
            table-width-mode="wide"
            :preferences="tablePrefs"
            :data="rows"
            :foot-data="spotPageFootData"
            :loading="loading"
            @sort-change="onSortChange"
            @reset-preferences="onResetPreferences"
          >
            <template #toolbar-left>
              <span class="spot-table-count">共 {{ listMeta.total }} 条 · 第 {{ listMeta.page }} / {{ listMeta.totalPages || 1 }} 页</span>
            </template>
            <template #selection="{ row }">
              <t-checkbox
                :checked="selectedMap.has(row.id)"
                :disabled="Boolean(rowSelectionDisabledReason(row))"
                :title="rowSelectionDisabledReason(row) || '选择加入合并报销'"
                @change="(checked: boolean) => toggleRowSelection(row, checked)"
              />
            </template>
            <template #code="{ row }">
              <JgBusinessRecordLink
                :new-tab="false"
                business-type="spot_procurement"
                :record-id="row.id"
                :label="row.code"
                mono
              />
            </template>
            <template #project="{ row }">
              {{ row.project.code }} · {{ row.project.name }}
            </template>
            <template #arrival="{ row }">
              <span class="jg-mono-code">{{ arrivalDateText(row) }}</span>
            </template>
            <template #participants="{ row }">
              <div class="two-line-cell">
                <strong>{{ row.applicationName ?? row.applicant.name }}</strong>
                <span>采购：{{ row.purchaserName ?? row.handler.name }}</span>
              </div>
            </template>
            <template #estimatedAmount="{ row }">
              <span class="spot-amount-cell">{{ row.requestProtocolVersion === 2 ? (row.estimatedTotalAmount == null ? "待确定" : `${row.estimatedTotalAmount} 元`) : formatCentsDisplay(row.approvedAmountCents, { emptyText: "待确定" }) }}</span>
            </template>
            <template #materialReason="{ row }">
              <div class="two-line-cell">
                <strong>{{ row.receiptWorkbench.materialSummary }}</strong>
                <JgLedgerSummaryCell
                  v-if="row.reason"
                  :text="row.reason"
                />
              </div>
            </template>
            <template #fulfillment="{ row }">
              <div class="two-line-cell">
                <span v-if="row.mergedReimbursement && (row.mergedReimbursement.isMergedReimbursement || row.mergedReimbursement.linkedProcurementCount > 1)">
                  合并整单 {{ formatCentsDisplay(row.mergedReimbursement.totalAmountCents) }}（{{ row.mergedReimbursement.linkedProcurementCount }}张）{{ spotMergedReimbursementCount(row) > 1 ? ` · 共${spotMergedReimbursementCount(row)}笔报销` : "" }}
                </span>
                <span v-else-if="row.mergedReimbursement">
                  已关联报销 {{ row.mergedReimbursement.claimCode }}{{ spotMergedReimbursementCount(row) > 1 ? ` 等${spotMergedReimbursementCount(row)}笔` : "" }}
                </span>
                <span v-else-if="row.requestProtocolVersion === 2 && row.status === 'approved_in_progress'">
                  {{ row.purchaseTask?.canHandle ? "已批待付款/办理" : "审批已通过，办理中" }}
                </span>
                <span v-else-if="row.requestProtocolVersion === 2 && row.status === 'closed'">
                  已完成
                </span>
                <span v-else-if="row.requestProtocolVersion === 2">
                  申请预计金额：{{ row.estimatedTotalAmount ?? "待确定" }}
                </span>
                <span v-else>付款：{{ paymentLabel(row) }}</span>
                <JgBusinessRecordLink
                  v-if="canFillPaymentDraft(row)"
                  :to="paymentDetailUrl(row.payment.paymentId)"
                  label="填写付款申请"
                  :new-tab="false"
                />
              </div>
            </template>
            <template #status="{ row }">
              <div class="two-line-cell">
                <JgStatusTag
                  :label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
                  :tone="statusTheme(row.status)"
                />
                <JgPendingHandlerCell
                  :names="row.currentHandlerNames ?? row.approval?.currentHandlerNames"
                  :mode="row.currentHandlerMode ?? row.approval?.currentHandlerMode"
                  :subtitle="row.currentHandlerSubtitle ?? row.approval?.currentHandlerSubtitle"
                  :fallback="row.approval.currentNodeName"
                  :my-approval-turn-state="row.myApprovalTurnState ?? row.approval?.myApprovalTurnState"
                  :nodes-ahead-count="row.nodesAheadCount ?? row.approval?.nodesAheadCount"
                  :my-upcoming-node-name="row.myUpcomingNodeName ?? row.approval?.myUpcomingNodeName"
                />
              </div>
            </template>
            <template #legacySupplier="{ row }">
              {{ resolveSpotProcurementLegacySupplier(row) }}
            </template>
            <template #createdAt="{ row }">
              <span class="jg-mono-code">{{ formatDateTime(row.createdAt) }}</span>
            </template>
            <template #updatedAt="{ row }">
              <span class="jg-mono-code">{{ formatDateTime(row.updatedAt) }}</span>
            </template>
            <template #operation="{ row }">
              <JgBusinessRecordLink
                :new-tab="false"
                business-type="spot_procurement"
                :record-id="row.id"
                label="查看详情"
              />
            </template>
          </JgLedgerTable>
        </div>
        <div
          v-else
          class="spot-procurement-feedback"
        >
          <JgResultState
            empty-title="当前条件下暂无零星采购"
            :empty-description="canCreateSpotProcurement ? '可调整筛选条件，或直接新建零星采购申请。' : '当前账号仅可查阅可见范围内的零星采购记录，可调整筛选条件查看。'"
          />
          <div
            v-if="canCreateSpotProcurement"
            class="spot-procurement-empty-actions"
          >
            <t-button
              theme="primary"
              size="small"
              @click="openCreate"
            >
              新建零星采购
            </t-button>
          </div>
        </div>
        <footer class="jg-ledger-card__footer spot-procurement-footer">
          <span>共 {{ listMeta.total }} 条 · 第 {{ listMeta.page }} / {{ listMeta.totalPages || 1 }} 页</span>
          <t-pagination
            v-if="listMeta.total > listMeta.pageSize"
            size="small"
            :current="listMeta.page"
            :page-size="listMeta.pageSize"
            :total="listMeta.total"
            @current-change="changePage"
          />
        </footer>
      </template>
      </template>
    </section>



    <p
      v-if="exportError"
      class="export-error"
      role="alert"
    >
      {{ exportError }}
    </p>

    <LedgerExportDialog
      v-model:visible="showExport"
      title="导出零星采购台账"
      :row-count="listMeta.total"
      :filters="exportFilters"
      :columns="exportColumnOptions"
      :visible-column-keys="exportVisibleColumnKeys"
      :busy="exporting"
      @confirm="confirmExport"
    />

    <t-dialog
      attach="body"
      :visible="createVisible"
      header="新建零星材料采购申请"
      width="min(1180px, 94vw)"
      :close-on-overlay-click="false"
      :close-btn="!createBusy"
      :close-on-esc-keydown="!createBusy"
      destroy-on-close
      @close="closeCreate"
    >
      <template #footer>
        <t-button
          variant="outline"
          :disabled="createBusy"
          @click="closeCreate"
        >
          取消
        </t-button>
        <t-button
          variant="outline"
          :loading="createBusy && !createRedirectToSubmit"
          :disabled="createSaveButtonDisabled"
          @click="saveDraft(false)"
        >
          保存草稿
        </t-button>
        <t-button
          theme="primary"
          :loading="createBusy && createRedirectToSubmit"
          :disabled="createSaveButtonDisabled"
          @click="saveDraft(true)"
        >
          保存并前往提交审批
        </t-button>
      </template>
      <p
        v-if="createSaveStatus"
        role="status"
      >
        {{ createSaveStatus }}
      </p>
      <div
        class="create-form"
        :inert="createBusy || !recoveryReady || undefined"
      >
        <p
          v-if="recoveryMessage"
          role="status"
        >
          {{ recoveryMessage }}
        </p>
        <div
          v-if="recoveryConflict && !createBusy"
          class="spot-create-recovery-conflict"
        >
          <t-alert
            theme="warning"
            message="另一页面已更新本机暂存，当前表单填写未被覆盖。确认无需保留旧暂存后，可以当前页面继续保存。"
          />
          <t-popconfirm
            content="确认忽略旧的本机暂存，以当前页面的填写内容继续保存？此操作不会影响已保存到系统的草稿。"
            :confirm-btn="{ content: '确认以当前页面继续', theme: 'primary' }"
            cancel-btn="取消"
            @confirm="adoptCurrentRecovery"
          >
            <t-button
              size="small"
              theme="warning"
              variant="outline"
            >
              忽略旧暂存，以当前页面继续保存
            </t-button>
          </t-popconfirm>
        </div>
        <t-popconfirm
          v-if="submissionUncertain && !createBusy"
          content="确认已核对采购台账？结束本次填写不会撤回或删除系统记录；下一份申请需要重新填写。"
          @confirm="finishRecovery"
        >
          <t-button variant="outline">
            已核对记录，结束本次填写
          </t-button>
        </t-popconfirm>
        <div>
          先填写材料需求，采购批准后再办理付款。
          <JgBusinessHelp
            label="采购申请"
            text="采购申请单号会在保存草稿时由系统自动生成。填写名称即可保存；未知数量、单价及到位时间可留空。姓名与部门空白时沿用本人资料；保存草稿不会提交审批。"
          />
        </div>
        <div class="form-grid">
          <label class="form-field form-field--wide">
            <span>项目 <b aria-hidden="true">*</b></span>
            <t-select
              :value="createForm.projectId"
              :options="createProjectOptions"
              :disabled="projectLockedByAttachments || submissionUncertain || !recoveryReady"
              filterable
              :filter="pinyinSelectFilter"
              placeholder="请选择项目（支持拼音搜索）"
              @change="handleCreateProjectChange"
              @blur="createFieldTouched.projectId = true"
            />
            <small
              v-if="createProjectFieldError"
              class="create-field-error"
              role="alert"
            >{{ createProjectFieldError }}</small>
            <small v-if="projectLockedByAttachments">附件属于当前项目；请先保存草稿，或移除附件后再切换项目。</small>
          </label>
        </div>
        <t-alert
          v-if="createForm.projectId && !capabilityBusy && (!capabilities?.enabled || !capabilities?.canCreate)"
          theme="warning"
          title="当前项目暂不能发起"
          :message="capabilities?.unavailableReason || '当前账号没有该项目的发起权限。'"
        />
        <ProcurementLineEditor
          ref="createLineEditorRef"
          :key="localDraftId"
          v-model="createForm.lines"
          @editor-input="createEditorInput"
        />
        <section class="attachment-section">
          <div>
            <h3>现场参考照片（可选）</h3>
            <p>{{ SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.acceptText }}，{{ SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.limitText }}；仅作申请参考，不作为实际采购凭证。</p>
            <p
              v-if="!createForm.projectId"
              class="attachment-project-hint"
            >
              请先在上方选择项目，再上传现场参考照片。
            </p>
          </div>
          <JgFileUploader
            ref="photoPicker"
            v-model="referencePhotoFiles"
            variant="compact"
            multiple
            :accept="SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.acceptAttribute"
            :max-bytes="SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.limitBytes"
            :validate-file="spotProcurementReferencePhotoFileError"
            :upload="uploadCreateReferencePhotoFile"
            :disabled="createBusy || submissionUncertain || !recoveryReady || !createForm.projectId"
            :disabled-reason="!createForm.projectId ? '请先在上方选择项目后再上传' : ''"
            select-button-text="选择或拖入现场照片"
            preview-reason="核对零星采购现场参考照片"
            download-reason="下载零星采购现场参考照片"
            @error="(msg) => { createError = msg; }"
          />
        </section>
        <section class="attachment-section">
          <div>
            <h3>报价单、材料清单或其他说明附件（可选）</h3>
            <p>{{ SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptText }}，{{ SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitText }}。</p>
            <p
              v-if="!createForm.projectId"
              class="attachment-project-hint"
            >
              请先在上方选择项目，再上传报价单或清单附件。
            </p>
          </div>
          <JgFileUploader
            ref="quotationPicker"
            v-model="quotationFiles"
            variant="compact"
            multiple
            :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
            :max-bytes="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitBytes"
            :validate-file="spotProcurementQuotationFileError"
            :upload="uploadCreateQuotationFile"
            :disabled="createBusy || submissionUncertain || !recoveryReady || !createForm.projectId"
            :disabled-reason="!createForm.projectId ? '请先在上方选择项目后再上传' : ''"
            select-button-text="选择或拖入报价单/附件"
            preview-reason="核对零星采购报价附件"
            download-reason="下载零星采购报价附件"
            @error="(msg) => { createError = msg; }"
          />
        </section>
        <details class="create-optional-section">
          <summary>更多选填信息（申请部门、申请人、要求到位日期、预计总金额、用途与备注）</summary>
          <div class="create-optional-section__body">
            <div class="form-grid">
              <label class="form-field">
                <span>申请部门（空白沿用本人部门）</span>
                <t-input
                  v-model="createForm.applicationDepartment"
                  placeholder="如：工程部"
                />
              </label>
              <label class="form-field">
                <span>申请人（空白沿用本人姓名）</span>
                <t-input
                  v-model="createForm.applicationName"
                  placeholder="留空则默认本人"
                />
              </label>
              <section
                v-if="visibleApplicationTextSuggestions.length"
                class="form-field form-field--wide application-suggestions"
              >
                <span>同项目历史填写建议</span>
                <div>
                  <t-button
                    v-for="suggestion in visibleApplicationTextSuggestions"
                    :key="suggestion.versionId"
                    size="small"
                    variant="outline"
                    @click="applyApplicationTextSuggestion(suggestion)"
                  >
                    {{ suggestion.label }}
                  </t-button>
                </div>
                <small>仅复制文本，不创建账号或部门关系。</small>
              </section>
              <label class="form-field">
                <span>要求采购到位日期（可空）</span>
                <t-date-picker
                  v-model="createForm.requestedArrivalAt"
                  value-type="YYYY-MM-DD"
                />
                <small>未确定可留空。</small>
              </label>
              <label class="form-field">
                <span>申请预计总金额（元，可空）</span>
                <JgMoneyInput
                  v-model="createForm.estimatedTotalAmount"
                  unit="yuan"
                  :max-decimals="4"
                  :error="createAmountFieldError"
                  placeholder="未确定请留空；仅供采购核对"
                  @blur="createFieldTouched.estimatedTotalAmount = true"
                />
              </label>
              <label class="form-field form-field--wide">
                <span>物资用途及采购原因（可空）</span>
                <t-textarea
                  v-model="createForm.reason"
                  :autosize="{ minRows: 2, maxRows: 5 }"
                  placeholder="说明现场为什么需要本次零星采购"
                />
              </label>
              <label class="form-field form-field--wide">
                <span>备注（可选）</span>
                <t-textarea
                  v-model="createForm.note"
                  :autosize="{ minRows: 2, maxRows: 4 }"
                />
              </label>
            </div>
          </div>
        </details>
        <t-alert
          v-if="createError || (!createEditorPending && createDisabledReason)"
          :theme="createError ? 'error' : 'warning'"
          :title="createError ? '草稿暂未保存' : '完成必填项后可保存'"
          :message="createError || createDisabledReason"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      :visible="createCloseConfirm"
      header="当前填写尚未保存"
      :close-on-overlay-click="false"
      destroy-on-close
      :confirm-btn="{ content: '放弃未确认修改并关闭', theme: 'danger' }"
      cancel-btn="保留当前填写"
      @confirm="discardCreate"
      @cancel="keepCreate"
      @close="keepCreate"
    >
      当前单元格或草稿还有未保存修改。本机暂存不代表服务器已保存；点击「保留当前填写」可继续编辑并保存草稿。
    </t-dialog>
  </section>
</template>

<style scoped>
.spot-procurement-workbench {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  min-width: 0;
  color: var(--jg-color-text-primary);
}

.create-form,
.attachment-section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
  color: var(--jg-color-text-primary);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.spot-procurement-ledger__head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
  min-height: var(--jg-layout-table-row-height);
}

.spot-procurement-embedded-payments {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}

.spot-table-count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.spot-procurement-feedback {
  padding: var(--jg-space-lg);
}

.spot-procurement-mobile {
  padding: var(--jg-space-sm);
}

.spot-procurement-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.spot-amount-cell {
  display: block;
  text-align: right;
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
  color: var(--jg-color-text-primary);
}

.spot-procurement-ledger :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.spot-procurement-ledger :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}

.procurement-detail-link {
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-body);
}

.filter-field,
.form-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
}

.filter-field {
  flex: 1 1 160px;
  min-width: 160px;
}

.filter-field :deep(.t-date-picker),
.filter-field :deep(.t-select__wrap) {
  width: 100%;
  min-width: 0;
}

.filter-field--project {
  flex: 0 1 200px;
  min-width: 160px;
}

.filter-field--keyword {
  flex: 0 1 var(--jg-layout-filter-keyword-width);
  max-width: 320px;
}

.filter-field > span,
.form-field > span,
.form-field > small,
.attachment-section p,
.form-field b {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.form-field > small.create-field-error {
  color: var(--jg-color-danger);
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.spot-create-recovery-conflict {
  display: grid;
  justify-items: start;
  gap: var(--jg-space-sm);
}

.form-field--wide {
  grid-column: 1 / -1;
}

.application-suggestions > div {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.attachment-section h3,
.attachment-section p {
  margin: 0;
}

.attachment-section h3 {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
}

.attachment-section p {
  margin-top: var(--jg-space-xs);
}

.two-line-cell {
  display: grid;
  justify-items: start;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.two-line-cell span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.two-line-cell strong {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-medium);
  white-space: normal;
  overflow-wrap: anywhere;
}

.attachment-section {
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.attachment-project-hint {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-warning);
  font-size: var(--jg-font-size-meta);
}

.create-optional-section {
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
}

.create-optional-section summary {
  cursor: pointer;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.create-optional-section__body {
  display: grid;
  gap: var(--jg-space-md);
  margin-top: var(--jg-space-md);
}

.export-error {
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

.spot-procurement-empty-actions {
  display: flex;
  justify-content: center;
  margin-top: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .spot-procurement-workbench {
    gap: var(--jg-space-md);
  }
  .spot-procurement-ledger__metrics {
    display: none;
  }
  .filter-field,
  .filter-field--project,
  .filter-field--keyword {
    flex-basis: 100%;
    min-width: 0;
    max-width: 100%;
  }
  .form-grid {
    grid-template-columns: 1fr;
  }
  .form-field--wide {
    grid-column: auto;
  }
}
</style>
