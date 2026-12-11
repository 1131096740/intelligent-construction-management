<script setup lang="ts">
import type { SpotProcurementStatus } from "@jiangkong/shared-domain";
import type { UploadFile } from "tdesign-vue-next";
import { MessagePlugin } from "tdesign-vue-next";
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref, toRef, watch } from "vue";
import {
  LEDGER_STICKY_HEADER_AFFIX,
  formatCentsBigIntYuan,
  sumDisplayAmounts
} from "../../lib/ledger-totals";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import { useAuthStore } from "../../auth/auth.store";
import { createDebouncedRecoverySaver, localBusinessForm } from "../../lib/local-business-form";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { centsTextToYuanText } from "../../lib/money";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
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
import BusinessHelp from "../../components/BusinessHelp.vue";
import ProcurementBusinessNav from "./components/ProcurementBusinessNav.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import BusinessTableToolbar from "../../components/BusinessTableToolbar.vue";
import LedgerExportDialog from "../../components/LedgerExportDialog.vue";
import LedgerColumnSettings from "../../components/LedgerColumnSettings.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import {
  SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY,
  SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY,
  spotProcurementQuotationFileError,
  spotProcurementReferencePhotoFileError
} from "../../components/file-upload-policy.config";
import type { ProcurementLineDraft } from "./components/ProcurementLineEditor.vue";
const ProcurementLineEditor = defineAsyncComponent(() => import("./components/ProcurementLineEditor.vue"));
import ProcurementStatusSummary from "./components/ProcurementStatusSummary.vue";
import {
  normalizeColumnOrder,
  normalizeColumnWidths,
  normalizeVisibleColumnKeys,
  readPersonalTablePreferences,
  writePersonalTablePreferences,
  type PersonalTableSort
} from "../../app/personal-table-preferences";

const route = useRoute();
const router = useRouter();
const activeWorkbenchTab = computed(() =>
  route.query.tab === "payments" ? "payments" : "requests"
);
const auth = useAuthStore();
const isCompact = useCompactViewport(720);
const quotationPicker = ref<InstanceType<typeof DurableFilePicker>>();
const photoPicker = ref<InstanceType<typeof DurableFilePicker>>();
const fileBusy = reactive({ quotation: false, photo: false });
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
const createError = ref("");
type SavedRequestDraft = {id: string; versionId: string; revision: number};
const savedRequestDraft = ref<SavedRequestDraft | undefined>();
const createSaveStatus = ref("");
const createEditorPending = ref(false);
const createEditorBuffered = ref(false);
const createCloseConfirm = ref(false);
const hasUnsavedCreate = computed(() => createEditorBuffered.value || submissionUncertain.value ||
  (savedRequestDraft.value ? JSON.stringify(createForm) !== savedCreateSignature :
    createForm.lines.some(row => ["materialName", "specification", "unit", "quantity", "estimatedUnitPrice", "estimatedAmount", "note"].some(key => row[key]?.trim())) ||
    [createForm.applicationDepartment, createForm.applicationName, createForm.requestedArrivalAt, createForm.estimatedTotalAmount, createForm.reason, createForm.note].some(value => value.trim())));
function createEditorInput(state: {pending: boolean; edited: boolean}) {
  createEditorPending.value = state.pending;
  createEditorBuffered.value = state.pending && (createEditorBuffered.value || state.edited);
  if (createEditorBuffered.value) {clearTimeout(createSaveTimer); createSaveStatus.value = "当前单元格尚未确认，请按Tab或Enter后保存";}
  else queueCreateSave();
}
function closeCreate() {
  if (createBusy.value) return;
  clearTimeout(createSaveTimer);
  if (hasUnsavedCreate.value) createCloseConfirm.value = true;
  else createVisible.value = false;
}
function discardCreate() {
  clearTimeout(createSaveTimer);
  recoverySaver.cancel();
  createCloseConfirm.value = false;
  createVisible.value = false;
  createEditorPending.value = false;
  createEditorBuffered.value = false;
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
  if (createEditorBuffered.value || createCloseConfirm.value || !createVisible.value || !recoveryReady.value || submissionUncertain.value || createDisabledReason.value || JSON.stringify(createForm) === savedCreateSignature) return;
  createSaveStatus.value = "有待保存修改";
  createSaveTimer = setTimeout(() => {if (!createBusy.value) void persistDraft(true);}, 800);
}
onBeforeUnmount(() => clearTimeout(createSaveTimer));

const quotationFiles = ref<UploadFile[]>([]);
const referencePhotoFiles = ref<UploadFile[]>([]);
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

const spotPageFootData = computed(() => {
  if (!rows.value.length) return [];
  const amounts = rows.value.map((row) =>
    row.requestProtocolVersion === 2
      ? row.estimatedTotalAmount == null
        ? null
        : String(row.estimatedTotalAmount)
      : row.approvedAmountCents
        ? centsTextToYuanText(row.approvedAmountCents)
        : null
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
const tableSort = ref<PersonalTableSort | null>(null);
const advancedFiltersOpen = ref(false);
const showColumnSettings = ref(false);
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
let recoveryOwner = "";
let recovery: ReturnType<typeof localBusinessForm<{ form: typeof createForm; id: string; uncertain: boolean; serverDraft?: SavedRequestDraft }>> | undefined;
function writeRecoveryNow() {
  if (!recoveryReady.value || !recovery) return false;
  try {
    recovery.save({ form: createForm, id: localDraftId.value, uncertain: submissionUncertain.value, serverDraft: savedRequestDraft.value });
    recoveryMessage.value = "填写已暂存本机，保存草稿后才能在其他设备继续。";
    return true;
  } catch { recoveryMessage.value = "本机暂存失败，请保留当前页面并检查浏览器存储或其他已打开页面。"; return false; }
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
const projectLockedByAttachments = computed(() => Boolean(savedRequestDraft.value) || createBusy.value || fileBusy.quotation || fileBusy.photo || quotationFiles.value.length > 0 || referencePhotoFiles.value.length > 0);
async function changeAttachments(task: () => Promise<void>) {
  const current = recovery;
  if (!current || !recoveryReady.value || createBusy.value || submissionUncertain.value) throw new Error("请先核对本次草稿状态，再添加或移除附件。");
  await current.submit(async () => {
    if (current !== recovery || auth.user?.id !== recoveryOwner || !recoveryReady.value || createBusy.value || submissionUncertain.value) throw new Error("草稿或登录状态已变化，请回到原页面核对；本次未修改附件。");
    if (!persistRecovery()) throw new Error("另一页面已更新这份填写，请回到原页面继续；本次未修改附件。");
    await task();
  });
}

const baseColumns = [
  { colKey: "code", title: "采购编号", width: 130, required: true },
  { colKey: "project", title: "项目", width: 180, required: true },
  { colKey: "participants", title: "申请人 / 采购人", width: 150, required: true },
  { colKey: "arrival", title: "到位日期", width: 120, required: false },
  { colKey: "materialReason", title: "材料与原因摘要", width: 250, required: true },
  { colKey: "estimatedAmount", title: "预计金额（元）", width: 140, required: false, align: "right" as const },
  { colKey: "fulfillment", title: "采购待办 / 付款", width: 210, required: false },
  { colKey: "status", title: "状态 / 当前办理", width: 160, required: false },
  { colKey: "updatedAt", title: "更新时间", width: 150, required: false }
];
const configurableColumnKeys = baseColumns.map((column) => column.colKey);
const preferenceKey = computed(() =>
  auth.user?.id ? `jiangkong:web-admin:spot-procurement-ledger:${auth.user.id}` : ""
);
const preferences = ref({
  visibleColumnKeys: [...configurableColumnKeys],
  columnOrder: [...configurableColumnKeys],
  columnWidths: {} as Record<string, number>
});
const columns = computed(() => {
  const visible = new Set(preferences.value.visibleColumnKeys);
  const byKey = new Map(baseColumns.map((column) => [column.colKey, column]));
  const ordered = preferences.value.columnOrder
    .map((key) => byKey.get(key))
    .filter((column): column is (typeof baseColumns)[number] => Boolean(column))
    .filter((column) => visible.has(column.colKey))
    .map(({ colKey, title, width, align }) => ({
      colKey,
      title,
      width: preferences.value.columnWidths[colKey] ?? width,
      ...(align ? { align } : {}),
      sorter: colKey === "updatedAt"
    }));
  return [
    { colKey: "selection", title: "选单", width: 56, align: "center" as const, fixed: "left" as const },
    ...ordered,
    { colKey: "operation", title: "操作", width: 80, fixed: "right" as const }
  ];
});
const visibleColumnOptions = computed(() =>
  baseColumns.map((column) => ({
    key: column.colKey,
    label: column.title,
    required: Boolean(column.required)
  }))
);
const exportFilters = computed(() => {
  const filtersValue: Array<{ label: string; value: string }> = [];
  const project = projectOptions.value.find((option) => option.value === filters.projectId);
  if (project && project.value) filtersValue.push({ label: "项目", value: project.label });
  if (filters.view !== "active") filtersValue.push({ label: "生命周期", value: filters.view === "ended" ? "已放弃草稿" : "办理中记录" });
  if (filters.status) filtersValue.push({ label: "采购状态", value: statusOptions.find((option) => option.value === filters.status)?.label ?? filters.status });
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
  { label: "已办结", value: "closed" },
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

const createDisabledReason = computed(() => {
  if (!recoveryReady.value) return "正在恢复本机填写，请稍候。";
  if (submissionUncertain.value) return "上次保存结果待确认，请关闭窗口，到采购台账核对本次草稿，确认前不要重复创建。";
  if (fileBusy.quotation || fileBusy.photo) return "附件原文件仍在处理，请完成添加后保存。";
  if (capabilityBusy.value) return "正在核对该项目的发起权限。";
  if (!createForm.projectId) return "请选择项目。";
  if (!capabilities.value?.enabled) {
    return capabilities.value?.unavailableReason ?? "该项目尚未开放零星采购。";
  }
  if (!capabilities.value.canCreate) {
    return capabilities.value.unavailableReason ?? "当前账号无权在该项目新建零星采购。";
  }
  if (!entryDefinitions.value) return "零采填写定义尚未读取完成。";
  if (!createForm.lines.length) return "请至少填写一条材料明细。";
  for (const [index, line] of createForm.lines.entries()) {
    const rowNumber = index + 1;
    if (!line.materialName.trim()) return `第 ${rowNumber} 行请填写材料名称。`;
    if (line.quantity.trim() && !isQuantity(line.quantity)) return `第 ${rowNumber} 行数量必须大于 0，最多4位小数。`;
  }
  return "";
});

watch([createForm, entryDefinitions], queueCreateSave, {deep: true, flush: "post"});

function blankLine(): ProcurementLineDraft {
  return {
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
  const date = new Date(row.requestedArrivalAt);
  return Number.isNaN(date.getTime()) ? row.requestedArrivalAt : date.toLocaleDateString("zh-CN");
}

function paymentLabel(row: SpotProcurementListItemReadModel) {
  if (!isRealPaymentSummary(row.payment)) return "历史单据待迁移";
  if (row.payment.approvalAmountCents === null) return "付款金额待确定";
  return row.payment.statusLabel;
}

function receiptLabel(row: SpotProcurementListItemReadModel) {
  return "label" in row.receipt
    ? row.receipt.label
    : row.receipt.statusLabel;
}

function updatedAt(value: string) {
  return value.replace("T", " ").slice(0, 16);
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
  openRouteInNewTab(router, `/零星采购/${encodeURIComponent(procurementId)}`);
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
  tableSort.value = null;
  clearSelection();
  void loadWorkbench(1);
}

function searchByKeyword() {
  clearSelection();
  void loadWorkbench(1);
}

function onSortChange(context: { sortBy?: string; descending?: boolean }) {
  tableSort.value = context.sortBy
    ? { key: context.sortBy, direction: context.descending ? "desc" : "asc" }
    : null;
  savePreferences();
  void loadWorkbench(1);
}

function onColumnsChange(keys: string[]) {
  preferences.value.visibleColumnKeys = normalizeVisibleColumnKeys(keys, configurableColumnKeys);
  savePreferences();
}

function onColumnOrderChange(order: string[]) {
  preferences.value.columnOrder = normalizeColumnOrder(order, configurableColumnKeys);
  savePreferences();
}

function onColumnWidthsChange(widths: Record<string, number>) {
  preferences.value.columnWidths = normalizeColumnWidths(widths, configurableColumnKeys);
  savePreferences();
}

function savePreferences() {
  if (!preferenceKey.value) return;
  writePersonalTablePreferences(getPreferenceStorage(), preferenceKey.value, {
    query: filters.keyword,
    visibleColumnKeys: preferences.value.visibleColumnKeys,
    columnOrder: preferences.value.columnOrder,
    columnWidths: preferences.value.columnWidths,
    sort: tableSort.value
  });
}

function loadPreferences() {
  if (!preferenceKey.value) return;
  const saved = readPersonalTablePreferences(
    getPreferenceStorage(),
    preferenceKey.value,
    configurableColumnKeys
  );
  preferences.value = {
    visibleColumnKeys: saved.visibleColumnKeys,
    columnOrder: normalizeColumnOrder(saved.columnOrder, configurableColumnKeys),
    columnWidths: normalizeColumnWidths(saved.columnWidths, configurableColumnKeys)
  };
  tableSort.value = saved.sort;
  if (saved.query && !filters.keyword) filters.keyword = saved.query;
}

function getPreferenceStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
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
      columns: preferences.value.visibleColumnKeys.join(",")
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
  recoveryMessage.value = "正在恢复本机填写，请稍候。";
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
      if (saved) { Object.assign(createForm, saved.form); localDraftId.value = saved.id; submissionUncertain.value = saved.uncertain; savedRequestDraft.value = saved.serverDraft; }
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
  createForm.applicationDepartment = suggestion.applicationDepartment;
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

function saveDraft() { return persistDraft(false); }

async function persistDraft(automatic: boolean) {
  await nextTick();
  if (createEditorPending.value && createEditorBuffered.value) {
    createError.value = "请先按Tab或Enter确认当前单元格，填写仍保留，本次尚未保存";
    return;
  }
  const requestedSignature = JSON.stringify(createForm);
  clearTimeout(createSaveTimer);
  if (createBusy.value) return;
  if (createDisabledReason.value) {
    createError.value = createDisabledReason.value;
    return;
  }
  createBusy.value = true;
  createSaveStatus.value = "保存中";
  createError.value = "";
  creationRequestStarted = false;
  try {
    const current = recovery;
    if (!current) throw new Error("本机草稿尚未就绪，请保留填写并重新登录后再试。");
    await current.submit(async () => {
    if (auth.user?.id !== recoveryOwner || current !== recovery) throw new Error("登录或草稿状态已变化，本次未提交，请重新打开填写窗口。");
    if (!quotationPicker.value || !photoPicker.value) throw new Error("附件尚未读取完成，请稍后再保存。");
    await Promise.all([quotationPicker.value.synchronize(), photoPicker.value.synchronize()]);
    const submittedForm = JSON.parse(JSON.stringify(createForm)) as typeof createForm;
    const submittedQuotes = selectedUploadFiles(quotationFiles.value);
    const submittedPhotos = selectedUploadFiles(referencePhotoFiles.value);
    const projectId = requiredText(submittedForm.projectId, "项目");
    const attachments: SpotProcurementAttachmentPayload[] = [];
    for (const file of submittedQuotes) {
      assertQuotationFile(file);
      const uploaded = await uploadSpotProcurementCreateFileWithCapability(
        projectId,
        file
      );
      attachments.push({ fileId: uploaded.id, category: "merchant_quote" });
    }
    for (const file of submittedPhotos) {
      assertReferencePhotoFile(file);
      const uploaded = await uploadSpotProcurementCreateFileWithCapability(
        projectId,
        file
      );
      attachments.push({ fileId: uploaded.id, category: "reference_photo" });
    }
    submissionUncertain.value = true;
    if (!persistRecovery()) { submissionUncertain.value = false; throw new Error("本机暂存失败，本次尚未提交。请保留当前页面并检查浏览器存储。"); }
    const body = {
      entryDefinitionVersions: entryDefinitions.value
        ? {
            application: entryDefinitions.value.application.version,
            line: entryDefinitions.value.line.version
          }
        : undefined,
      applicationDepartment: submittedForm.applicationDepartment.trim() || undefined,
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
    if (automatic) return;
    recoverySaver.cancel();
    try { recovery?.complete({ form: submittedForm, id: localDraftId.value, uncertain: false }); } catch { /* Business creation is already confirmed. */ }
    const attachmentIds = (files: File[]) => files.flatMap((file) => {
      const id = (file as File & { uploadRequestKey?: string }).uploadRequestKey;
      return id ? [id] : [];
    });
    await Promise.allSettled([quotationPicker.value?.removeConfirmed(attachmentIds(submittedQuotes)), photoPicker.value?.removeConfirmed(attachmentIds(submittedPhotos))]);
    recoveryReady.value = false;
    localDraftId.value = crypto.randomUUID();
    submissionUncertain.value = false;
    createVisible.value = false;
    resetCreateForm();
    await MessagePlugin.success(`零星材料采购草稿已保存，采购申请单号为 ${result.code}。`);
    await router.push(`/零星采购/${encodeURIComponent(result.procurementId)}`);
    });
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (!creationRequestStarted || (status && status >= 400 && status < 500)) { submissionUncertain.value = false; persistRecovery(); }
    createError.value = formatUnknownApiError(error, "零星采购草稿保存失败");
    createSaveStatus.value = "保存失败，当前填写保留";
    if (creationRequestStarted && (status === 409 || !status || status >= 500)) {submissionUncertain.value = true; createSaveStatus.value = "保存结果待核对，请保留当前填写并核对服务器最新内容"; persistRecovery();}
  } finally {
    createBusy.value = false;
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
  file: File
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
  return uploadSpotProcurementCreateFile(projectId, file, file.name, (file as File & { uploadRequestKey?: string }).uploadRequestKey);
}

function selectedUploadFiles(files: UploadFile[]) {
  return files.flatMap((file) => (file.raw instanceof File ? [file.raw] : []));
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
    ...(row.requestProtocolVersion === 2 ? [{label: "采购待办", value: row.purchaseTask?.pending ? row.purchaseTask.label : row.statusLabel}] : [{ label: "付款", value: paymentLabel(row) }, { label: "收货", value: receiptLabel(row) }]),
    { label: "当前办理", value: row.approval.currentNodeName || row.statusLabel }],
  nextAction: mobilePaymentShortcutIds.value.has(row.id) ? "填写付款申请" : row.status === "draft" ? "继续填写" : "查看办理进度",
  to: canFillPaymentDraft(row) && isRealPaymentSummary(row.payment) && row.payment.paymentId
    ? paymentDetailUrl(row.payment.paymentId)
    : `/零星采购/${encodeURIComponent(row.id)}`
})));
function openMobileRow(id: string) {
  const row = rows.value.find((item) => item.id === id);
  if (row && canFillPaymentDraft(row) && isRealPaymentSummary(row.payment) && row.payment.paymentId) {
    openRouteInNewTab(router, paymentDetailUrl(row.payment.paymentId));
  } else openDetail(id);
}

watch(preferenceKey, loadPreferences, { immediate: true });
onMounted(() => {
  void Promise.all([loadReferenceData(), loadWorkbench(listMeta.value.page)]);
});
</script>

<template>
  <section class="spot-procurement-workbench jg-responsive-ledger">
    <BusinessPageHeader title="零星采购工作台">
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
          theme="primary"
          size="small"
          @click="openCreate"
        >
          新建采购申请
        </t-button>
      </template>
    </BusinessPageHeader>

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
      <BusinessTableToolbar
        title="采购台账筛选"
        appearance="embedded"
      >
        <template #actions>
          <t-button
            size="small"
            variant="outline"
            :loading="loading"
            @click="searchByKeyword"
          >
            查询
          </t-button>
          <t-button
            class="advanced-filters-toggle"
            size="small"
            variant="outline"
            :aria-expanded="advancedFiltersOpen"
            aria-controls="spot-procurement-advanced-filters"
            @click="advancedFiltersOpen = !advancedFiltersOpen"
          >
            {{ advancedFiltersOpen ? "收起筛选" : "更多筛选" }}
          </t-button>
          <t-button
            size="small"
            variant="text"
            @click="showColumnSettings = !showColumnSettings"
          >
            {{ showColumnSettings ? "收起列设置" : "列设置" }}
          </t-button>
          <t-button
            v-if="advancedFiltersOpen || filters.projectId || filters.keyword || filters.status || filters.dateFrom || filters.dateTo || filters.view !== 'active'"
            size="small"
            variant="text"
            @click="resetFilters"
          >
            重置筛选
          </t-button>
        </template>
        <label class="filter-field filter-field--project">
          <span class="sr-only">项目</span>
          <t-select
            v-model="filters.projectId"
            :options="projectOptions"
            placeholder="全部项目"
          />
        </label>
        <label class="filter-field filter-field--keyword">
          <span class="sr-only">关键词</span>
          <t-input
            v-model="filters.keyword"
            clearable
            placeholder="申请编号、申请人、材料或采购原因"
            @enter="searchByKeyword"
          />
        </label>
        <div
          id="spot-procurement-advanced-filters"
          class="advanced-filters"
          :class="{ 'advanced-filters--collapsed': !advancedFiltersOpen }"
        >
          <label class="filter-field">
            <span>生命周期</span>
            <t-select
              v-model="filters.view"
              :options="[{ label: '办理中记录', value: 'active' }, { label: '已放弃草稿', value: 'ended' }]"
              @change="changeLifecycleView"
            />
          </label>
          <label class="filter-field">
            <span>采购状态</span>
            <t-select
              v-model="filters.status"
              :options="visibleStatusOptions"
            />
          </label>
          <label class="filter-field">
            <span>开始日期</span>
            <t-date-picker
              v-model="filters.dateFrom"
              value-type="YYYY-MM-DD"
              clearable
            />
          </label>
          <label class="filter-field">
            <span>结束日期</span>
            <t-date-picker
              v-model="filters.dateTo"
              value-type="YYYY-MM-DD"
              clearable
            />
          </label>
        </div>
      </BusinessTableToolbar>

      <div
        v-if="showColumnSettings"
        class="spot-procurement-column-panel"
      >
        <LedgerColumnSettings
          :columns="visibleColumnOptions"
          :visible-column-keys="preferences.visibleColumnKeys"
          :column-order="preferences.columnOrder"
          :column-widths="preferences.columnWidths"
          @update:visible-column-keys="onColumnsChange"
          @update:column-order="onColumnOrderChange"
          @update:column-widths="onColumnWidthsChange"
        />
      </div>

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
          class="spot-procurement-mobile"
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
                :new-tab="true"
              />
            </template>
          </BusinessMobileCards>
        </div>
        <div
          v-else-if="rows.length"
          class="jg-table-region jg-table-region--wide jg-desktop-record-list"
        >
          <t-table
            row-key="id"
            size="small"
            table-layout="fixed"
            table-content-width="1430px"
            :columns="columns"
            :data="rows"
            :foot-data="spotPageFootData"
            :header-affixed-top="LEDGER_STICKY_HEADER_AFFIX"
            :loading="loading"
            :sort="tableSort ? { sortBy: tableSort.key, descending: tableSort.direction === 'desc' } : undefined"
            horizontal-scroll-affixed-bottom
            @sort-change="onSortChange"
          >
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
                :new-tab="true"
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
              <span class="spot-amount-cell">{{ row.requestProtocolVersion === 2 ? (row.estimatedTotalAmount == null ? "待确定" : `${row.estimatedTotalAmount} 元`) : (row.approvedAmountCents ? `¥${centsTextToYuanText(row.approvedAmountCents)}` : "待确定") }}</span>
            </template>
            <template #materialReason="{ row }">
              <div class="two-line-cell">
                <strong>{{ row.receiptWorkbench.materialSummary }}</strong>
                <span>{{ row.reason }}</span>
              </div>
            </template>
            <template #fulfillment="{ row }">
              <div class="two-line-cell">
                <span v-if="row.mergedReimbursement && (row.mergedReimbursement.isMergedReimbursement || row.mergedReimbursement.linkedProcurementCount > 1)">
                  合并整单 ¥{{ centsTextToYuanText(row.mergedReimbursement.totalAmountCents) }}（{{ row.mergedReimbursement.linkedProcurementCount }}张）
                </span>
                <span v-else-if="row.mergedReimbursement">
                  已关联报销 {{ row.mergedReimbursement.claimCode }}
                </span>
                <span v-else-if="row.requestProtocolVersion === 2 && row.status === 'approved_in_progress'">
                  {{ row.purchaseTask?.canHandle ? "已批待付款/办理" : "审批已通过，办理中" }}
                </span>
                <span v-else-if="row.requestProtocolVersion === 2 && row.status === 'closed'">
                  已办结
                </span>
                <span v-else-if="row.requestProtocolVersion === 2">
                  申请预计金额：{{ row.estimatedTotalAmount ?? "待确定" }}
                </span>
                <span v-else>付款：{{ paymentLabel(row) }}</span>
                <JgBusinessRecordLink
                  v-if="canFillPaymentDraft(row)"
                  :to="paymentDetailUrl(row.payment.paymentId)"
                  label="填写付款申请"
                  :new-tab="true"
                />
              </div>
            </template>
            <template #status="{ row }">
              <div class="two-line-cell">
                <t-tag
                  size="small"
                  :theme="statusTheme(row.status)"
                  variant="light"
                >
                  {{ row.statusLabel }}
                </t-tag>
                <span>{{ row.approval.currentNodeName || "—" }}</span>
              </div>
            </template>
            <template #updatedAt="{ row }">
              <span class="jg-mono-code">{{ updatedAt(row.updatedAt) }}</span>
            </template>
            <template #operation="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                business-type="spot_procurement"
                :record-id="row.id"
                label="查看详情"
              />
            </template>
          </t-table>
        </div>
        <div
          v-else
          class="spot-procurement-feedback"
        >
          <EmptyBusinessState
            title="当前条件下暂无零星采购"
            description="可调整筛选条件，或点击右上角“新建采购申请”开始填写。"
          />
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
      :columns="visibleColumnOptions"
      :visible-column-keys="preferences.visibleColumnKeys"
      :busy="exporting"
      @confirm="confirmExport"
    />

    <t-dialog
      :visible="createVisible"
      header="新建零星材料采购申请"
      width="min(1180px, 94vw)"
      :close-on-overlay-click="false"
      :close-btn="!createBusy"
      :close-on-esc-keydown="!createBusy"
      :confirm-btn="{ content: '保存草稿', theme: 'primary', loading: createBusy, disabled: Boolean(createDisabledReason) }"
      :cancel-btn="{ content: '取消', disabled: createBusy }"
      @confirm="saveDraft"
      @close="closeCreate"
    >
      <p role="status">
        {{ createSaveStatus }}
      </p>
      <div
        class="create-form"
        :inert="createBusy || !recoveryReady || undefined"
      >
        <p role="status">
          {{ recoveryMessage }}
        </p>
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
          <BusinessHelp
            label="采购申请"
            text="采购申请单号会在保存草稿时由系统自动生成。填写名称即可保存；未知数量、单价及到位时间可留空。姓名与部门空白时沿用本人资料；保存草稿不会提交审批。"
          />
        </div>
        <div class="form-grid">
          <label class="form-field">
            <span>项目 <b aria-hidden="true">*</b></span>
            <t-select
              :value="createForm.projectId"
              :options="createProjectOptions"
              :disabled="projectLockedByAttachments || submissionUncertain || !recoveryReady"
              placeholder="请选择项目"
              @change="handleCreateProjectChange"
            />
            <small v-if="projectLockedByAttachments">附件属于当前项目；请先保存草稿，或移除附件后再切换项目。</small>
          </label>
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
              placeholder="如：杨帅"
            />
          </label>
          <section
            v-if="applicationTextSuggestions.length"
            class="form-field form-field--wide application-suggestions"
          >
            <span>同项目历史填写建议</span>
            <div>
              <t-button
                v-for="suggestion in applicationTextSuggestions"
                :key="suggestion.versionId"
                size="small"
                variant="outline"
                @click="applyApplicationTextSuggestion(suggestion)"
              >
                {{ suggestion.applicationDepartment }} · {{ suggestion.applicationName }}
              </t-button>
            </div>
            <small>仅复制文本，不创建账号或部门关系。</small>
          </section>
          <label class="form-field form-field--wide">
            <span>要求采购到位日期（可空）</span>
            <t-date-picker
              v-model="createForm.requestedArrivalAt"
              value-type="YYYY-MM-DD"
            />
            <small>未确定可留空。</small>
          </label>
          <label class="form-field form-field--wide"><span>申请预计总金额（元，可空）</span><t-input
            v-model="createForm.estimatedTotalAmount"
            placeholder="未确定请留空；仅供采购核对"
          /></label>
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
        <t-alert
          v-if="createForm.projectId && !capabilityBusy && (!capabilities?.enabled || !capabilities?.canCreate)"
          theme="warning"
          title="当前项目暂不能发起"
          :message="capabilities?.unavailableReason || '当前账号没有该项目的发起权限。'"
        />
        <ProcurementLineEditor
          :key="localDraftId"
          v-model="createForm.lines"
          @editor-input="createEditorInput"
        />
        <section class="attachment-section">
          <div>
            <h3>报价单、材料清单或其他说明附件（可选）</h3>
            <p>{{ SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptText }}，{{ SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitText }}。</p>
          </div>
          <DurableFilePicker
            ref="quotationPicker"
            v-model="quotationFiles"
            :owner="auth.user?.id || ''"
            :scope="recoveryReady && createForm.projectId ? `${localDraftId}:${createForm.projectId}:quotation` : ''"
            :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
            :limit-bytes="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitBytes"
            :disabled="createBusy || submissionUncertain || !recoveryReady"
            :run-mutation="changeAttachments"
            @busy="fileBusy.quotation = $event"
          />
        </section>
        <section class="attachment-section">
          <div>
            <h3>现场参考照片（可选）</h3>
            <p>{{ SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.acceptText }}，{{ SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.limitText }}；仅作申请参考，不作为实际采购凭证。</p>
          </div>
          <DurableFilePicker
            ref="photoPicker"
            v-model="referencePhotoFiles"
            :owner="auth.user?.id || ''"
            :scope="recoveryReady && createForm.projectId ? `${localDraftId}:${createForm.projectId}:photo` : ''"
            :accept="SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.acceptAttribute"
            :limit-bytes="SPOT_PROCUREMENT_REFERENCE_PHOTO_UPLOAD_POLICY.limitBytes"
            :disabled="createBusy || submissionUncertain || !recoveryReady"
            :run-mutation="changeAttachments"
            @busy="fileBusy.photo = $event"
          />
        </section>
        <t-alert
          v-if="createError || createDisabledReason"
          :theme="createError ? 'error' : 'warning'"
          :title="createError ? '草稿暂未保存' : '完成必填项后可保存'"
          :message="createError || createDisabledReason"
        />
      </div>
    </t-dialog>

    <t-dialog
      :visible="createCloseConfirm"
      header="当前填写尚未保存"
      :close-on-overlay-click="false"
      confirm-btn="放弃未确认修改并关闭"
      cancel-btn="保留当前填写"
      @confirm="discardCreate"
      @close="keepCreate"
    >
      当前单元格或草稿还有未保存修改。本机暂存不代表服务器已保存；请先确认单元格，再保存草稿。
    </t-dialog>
  </section>
</template>

<style scoped>
.spot-procurement-workbench,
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
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.spot-procurement-ledger__head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.spot-procurement-column-panel,
.spot-procurement-feedback {
  padding: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.spot-procurement-mobile {
  display: none;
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
  vertical-align: top;
}

.advanced-filters {
  display: flex;
  flex: 2 1 100%;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
  min-width: 0;
  padding-top: var(--jg-space-xs);
}

.advanced-filters--collapsed {
  display: none;
}

.procurement-detail-link {
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-body);
}

.filter-field,
.form-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.filter-field {
  flex: 1 1 160px;
}

.filter-field--project {
  flex: 0 1 200px;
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

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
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
  gap: 2px;
  min-width: 0;
}

.two-line-cell span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.two-line-cell strong {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.attachment-section {
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.export-error {
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

@media (max-width: 720px) {
  .spot-procurement-ledger__metrics {
    display: none;
  }
  .spot-procurement-mobile {
    display: block;
    padding: var(--jg-space-sm);
  }
  .filter-field,
  .filter-field--project,
  .filter-field--keyword {
    flex-basis: 100%;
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
