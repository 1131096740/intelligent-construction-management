<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { TableSort, UploadFile } from "tdesign-vue-next";
import type {
  TemporaryContractAdvanceCreateOptionsReadModel
} from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import {
  createTemporaryContractAdvance,
  fetchTemporaryContractAdvanceCreateOptions,
  fetchTemporaryContractAdvances,
  uploadTemporaryContractAdvanceAttachment,
  type TemporaryContractAdvanceListItemWithHandlers,
  type TemporaryContractAdvanceListResponseWithHandlers,
  type TemporaryContractAdvanceWorkbenchView
} from "../../api/temporary-contract-advance.api";
import { listBusinessParties } from "../../api/contract-workbench.api";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import { formatUnknownApiError } from "../../api/error-message";
import type { UserFormDraftDetail, UserFormDraftSummary } from "../../api/user-form-draft.api";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFileUploader from "../../components/JgFileUploader.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgFormDraftListPanel from "../../components/JgFormDraftListPanel.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, {
  type JgMobileRecordFact,
  type JgMobileRecordSecondaryAmount
} from "../../components/JgMobileRecordCard.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import {
  appendUpcomingTurnMobileText,
  hasUpcomingApprovalTurn
} from "../../components/jg-pending-handler.helpers";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import { useServerFormDraft } from "../../composables/useServerFormDraft";
import { notifySaveDraftAndStartNextResult } from "../../lib/form-draft-next";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { resolveBusinessRecordRoute } from "../../lib/business-record-route";
import { formatCentsDisplay, yuanTextToCentsText } from "../../lib/money";
import { formatBeijingDate, formatBeijingDateTime, todayBeijingDate } from "../../lib/date-display";
import { smartCompressFiles } from "../../lib/image-compression";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import {
  applyCounterpartyBankAutoFill,
  fetchCounterpartyBankInfo
} from "../../lib/counterparty-bank-autofill";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  sanitizeLedgerDisplayText
} from "../../lib/ledger-plain-text";
import {
  DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT,
  resolveNextTemporaryContractAdvanceSort,
  sortTemporaryContractAdvanceRows,
  TEMPORARY_CONTRACT_ADVANCE_COLUMNS,
  toTemporaryContractAdvanceSortParam
} from "./temporary-contract-advance-list.config";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const isCompact = useCompactViewport();

const loading = ref(false);
const loadError = ref("");
const activeView = ref<TemporaryContractAdvanceWorkbenchView>("all");
const projectFilter = ref(
  readSingleRouteQuery(route.query, "projectId") || readSingleRouteQuery(route.query, "project")
);
const keyword = ref(
  readSingleRouteQuery(route.query, "q") || readSingleRouteQuery(route.query, "keyword")
);
const listData = ref<TemporaryContractAdvanceListResponseWithHandlers>({
  summary: {
    totalCount: 0,
    pendingApprovalCount: 0,
    pendingPaymentCount: 0,
    openUnsettledCount: 0,
    overdueCount: 0,
    closedCount: 0,
    openBalanceTotalCents: "0",
    overdueBalanceTotalCents: "0"
  },
  items: []
});

const createOptions = ref<TemporaryContractAdvanceCreateOptionsReadModel>({ projects: [] });
const creatableProjects = computed(() =>
  createOptions.value.projects.filter((project) => project.canCreate)
);
const canCreateAny = computed(() => creatableProjects.value.length > 0);

const projectFilterOptions = computed(() => [
  { label: "全部可见项目", value: "" },
  ...createOptions.value.projects.map((p) => ({ label: `${p.code} ${p.name}`, value: p.id }))
]);

const viewTabs: ReadonlyArray<{ label: string; value: TemporaryContractAdvanceWorkbenchView }> = [
  { label: "全部", value: "all" },
  { label: "特批审批中", value: "pending_approval" },
  { label: "待财务实付", value: "pending_payment" },
  { label: "待补合同核销", value: "open_unsettled" },
  { label: "超期红警催办", value: "overdue" },
  { label: "已核销完成", value: "closed" }
];

const tablePrefs = useTablePreferences<TemporaryContractAdvanceListItemWithHandlers>({
  pageId: "temporary-contract-advance-ledger",
  schemaVersion: 3,
  userId: () => auth.user?.id,
  columns: TEMPORARY_CONTRACT_ADVANCE_COLUMNS,
  defaultSort: DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT
});

const lastActiveSort = ref(
  tablePrefs.sort.value ?? { ...DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT }
);

watch(
  () => tablePrefs.storageKey.value,
  () => {
    lastActiveSort.value =
      tablePrefs.sort.value ?? { ...DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT };
  }
);

function handleTableSortChange(nextSort: TableSort) {
  const resolved = resolveNextTemporaryContractAdvanceSort(nextSort, lastActiveSort.value);
  lastActiveSort.value = resolved;
  tablePrefs.setSort(resolved);
}

function handleResetTablePreferences() {
  lastActiveSort.value = { ...DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT };
}

const sortQueryParam = computed(() =>
  toTemporaryContractAdvanceSortParam(tablePrefs.sort.value)
);

const sortedItems = computed(() =>
  sortTemporaryContractAdvanceRows(listData.value.items, tablePrefs.sort.value)
);

const ledgerCountText = computed(() => `共 ${sortedItems.value.length} 笔待补合同暂付款`);

function statusTagTheme(status: string): "default" | "primary" | "warning" | "danger" | "success" {
  switch (status) {
    case "approval_pending":
      return "primary";
    case "returned_for_revision":
    case "approved_pending_payment":
    case "partially_paid":
      return "warning";
    case "paid_open":
      return "primary";
    case "closed":
      return "success";
    case "rejected":
    case "abandoned":
      return "danger";
    default:
      return "default";
  }
}

function mobileAdvanceSecondaryAmounts(
  row: TemporaryContractAdvanceListItemWithHandlers
): JgMobileRecordSecondaryAmount[] {
  return [
    { label: "已实付", value: formatCentsDisplay(row.paidAmountCents) },
    {
      label: "未核销余额",
      value: formatCentsDisplay(row.openBalanceCents),
      tone: row.isOverdue && row.openBalanceCents !== "0" ? "risk" : "neutral"
    }
  ];
}

function mobileAdvanceFacts(
  row: TemporaryContractAdvanceListItemWithHandlers
): JgMobileRecordFact[] {
  const handlerNames = (row.currentHandlerNames ?? []).map((name) => name.trim()).filter(Boolean);
  const handlerValue = appendUpcomingTurnMobileText(
    handlerNames.join(row.currentHandlerMode === "any" ? " / " : "、"),
    row
  );
  return [
    { key: "urgency", label: "急付原因", value: row.urgencyReason || "—", fullWidth: true },
    ...(handlerNames.length > 0 || hasUpcomingApprovalTurn(row)
      ? [{ key: "currentHandler", label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, value: handlerValue, fullWidth: true }]
      : []),
    { key: "signDate", label: "预计补签日", value: row.expectedSignDate || "—", mono: true },
    { key: "applicant", label: "经办人", value: row.applicantName || "—" },
    { key: "createdAt", label: "提交时间", value: formatBeijingDateTime(row.createdAt), mono: true, fullWidth: true }
  ];
}

async function loadList() {
  loading.value = true;
  loadError.value = "";
  try {
    listData.value = await fetchTemporaryContractAdvances({
      view: activeView.value,
      projectId: projectFilter.value || undefined,
      keyword: keyword.value.trim() || undefined,
      sort: sortQueryParam.value
    });
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "加载待补合同暂付款台账失败，请稍后重试");
  } finally {
    loading.value = false;
  }
}

async function loadOptions() {
  try {
    createOptions.value = await fetchTemporaryContractAdvanceCreateOptions();
  } catch {
    createOptions.value = { projects: [] };
  }
}

// Create Drawer state
const createDialogVisible = ref(false);
const submitting = ref(false);
const uploadingAttachment = ref(false);
const formError = ref("");
const partyOptions = ref<Array<{ id: string; name: string; unifiedSocialCreditCode: string | null }>>([]);
const draftListPanelRef = ref<InstanceType<typeof JgFormDraftListPanel> | null>(null);
const draftRecheckWarnings = ref<string[]>([]);
const optionsInitialized = ref(false);
let restoringDraftForm = false;

const formProjectId = ref("");
const formPayerCompanyId = ref("");
const formPartyId = ref("");
const formPayeeName = ref("");
const formPayeeCreditCode = ref("");
const formPayeeBankName = ref("");
const formPayeeBankAccount = ref("");
const formSummary = ref("");
const formUrgencyReason = ref("");
const formExpectedSignDate = ref("");
const formAmountYuan = ref("");
const TEMP_ADVANCE_ATTACHMENT_ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx";
const uploadedAttachments = ref<Array<{ id: string; originalName: string; sizeBytes: number }>>([]);
const localAttachmentFiles = ref<Record<string, File>>({});
const uploadedAttachmentGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  uploadedAttachments.value.map((file) => {
    const localFile = localAttachmentFiles.value[file.id] ?? null;
    return {
      id: file.id,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: localFile?.type || undefined,
      sizeBytes: file.sizeBytes || localFile?.size,
      localFile,
      uploadState: "uploaded",
      canDownload: Boolean(canCreateAny.value),
      canRemove: !uploadingAttachment.value
    };
  })
);

const selectedProjectCompanies = computed(() => {
  const project = creatableProjects.value.find((p) => p.id === formProjectId.value);
  return project?.participatingCompanies ?? [];
});

watch(formProjectId, (nextProjectId) => {
  if (restoringDraftForm) return;
  const project = creatableProjects.value.find((p) => p.id === nextProjectId);
  formPayerCompanyId.value = project?.participatingCompanies[0]?.companyEntityId ?? "";
  uploadedAttachments.value = [];
  localAttachmentFiles.value = {};
});

const partyBankAutoFillHint = ref("");
let partyBankLookupSeq = 0;

async function handlePartySelect(selectedId: unknown) {
  const id = typeof selectedId === "string" ? selectedId : "";
  formPartyId.value = id;
  partyBankAutoFillHint.value = "";
  if (!id) return;
  const party = partyOptions.value.find((p) => p.id === id);
  if (party) {
    formPayeeName.value = party.name;
    formPayeeCreditCode.value = party.unifiedSocialCreditCode ?? "";
  }
  const seq = ++partyBankLookupSeq;
  const info = await fetchCounterpartyBankInfo(id);
  if (seq !== partyBankLookupSeq || formPartyId.value !== id) return;
  const result = applyCounterpartyBankAutoFill(
    {
      bankName: formPayeeBankName.value,
      bankAccount: formPayeeBankAccount.value
    },
    info,
    ["bankName", "bankAccount"]
  );
  if (result.filledAny) {
    if (result.patch.bankName) formPayeeBankName.value = result.patch.bankName;
    if (result.patch.bankAccount) formPayeeBankAccount.value = result.patch.bankAccount;
    partyBankAutoFillHint.value = result.hint;
  }
}

async function ensurePartyOptionsLoaded() {
  if (partyOptions.value.length) return;
  try {
    const parties = (await listBusinessParties("")) as Array<{
      id?: string;
      name?: string;
      status?: string;
      unifiedSocialCreditCode?: string | null;
    }>;
    partyOptions.value = parties
      .filter((p) => p.status === "active" && typeof p.id === "string" && typeof p.name === "string")
      .map((p) => ({
        id: p.id!,
        name: p.name!,
        unifiedSocialCreditCode: p.unifiedSocialCreditCode ?? null
      }));
  } catch {
    partyOptions.value = [];
  }
}

function resetCreateFormFields() {
  formError.value = "";
  draftRecheckWarnings.value = [];
  partyBankAutoFillHint.value = "";
  formProjectId.value = creatableProjects.value[0]?.id ?? "";
  formPayerCompanyId.value =
    creatableProjects.value[0]?.participatingCompanies[0]?.companyEntityId ?? "";
  formPartyId.value = "";
  formPayeeName.value = "";
  formPayeeCreditCode.value = "";
  formPayeeBankName.value = "";
  formPayeeBankAccount.value = "";
  formSummary.value = "";
  formUrgencyReason.value = "";
  const defaultDate = new Date(Date.now() + 14 * 86_400_000);
  formExpectedSignDate.value = formatBeijingDate(defaultDate, "");
  formAmountYuan.value = "";
  uploadedAttachments.value = [];
  localAttachmentFiles.value = {};
}

async function resetCreateFormForNextEntry() {
  const preservedProjectId = formProjectId.value;
  partyBankLookupSeq += 1;
  restoringDraftForm = true;
  try {
    resetCreateFormFields();
    if (preservedProjectId && creatableProjects.value.some((p) => p.id === preservedProjectId)) {
      formProjectId.value = preservedProjectId;
      const project = creatableProjects.value.find((p) => p.id === preservedProjectId);
      formPayerCompanyId.value = project?.participatingCompanies[0]?.companyEntityId ?? "";
    }
    await nextTick();
  } finally {
    restoringDraftForm = false;
  }
}

async function handleSaveDraftAndStartNext() {
  if (submitting.value || uploadingAttachment.value || formDraft.status.value === "conflict") return;
  const result = await formDraft.saveDraftAndStartNext(resetCreateFormForNextEntry);
  if (result.outcome === "saved_and_reset" || result.outcome === "kept_and_reset") {
    refreshDraftListPanel();
  }
  notifySaveDraftAndStartNextResult(result, {
    scrollToTop: false,
    errorMessage: formDraft.errorMessage.value
  });
}

async function openCreateDrawer() {
  restoringDraftForm = true;
  try {
    resetCreateFormFields();
    createDialogVisible.value = true;
    await nextTick();
  } finally {
    restoringDraftForm = false;
  }
  formDraft.resetDraftState();
  await ensurePartyOptionsLoaded();
}

async function openCreateDrawerForDraft(draftId: string) {
  if (!canCreateAny.value) {
    loadError.value = "当前账号暂无发起待补合同暂付款的权限，无法恢复该草稿。";
    return;
  }
  if (createDialogVisible.value && formDraft.draftId.value === draftId) return;
  if (createDialogVisible.value && formDraft.hasUnsavedChanges.value) {
    const allow = await formDraft.requestLeaveGuard();
    if (!allow) return;
  }
  await ensurePartyOptionsLoaded();
  if (!createDialogVisible.value) {
    restoringDraftForm = true;
    try {
      resetCreateFormFields();
      createDialogVisible.value = true;
      await nextTick();
    } finally {
      restoringDraftForm = false;
    }
  }
  await formDraft.restoreFromDraftId(draftId);
}

async function handleResumeDraft(summary: UserFormDraftSummary) {
  await openCreateDrawerForDraft(summary.id);
}

async function requestCloseCreateDrawer() {
  if (submitting.value || !createDialogVisible.value) return;
  const allowClose = await formDraft.requestLeaveGuard();
  if (!allowClose) return;
  createDialogVisible.value = false;
  formDraft.resetDraftState();
  draftRecheckWarnings.value = [];
  refreshDraftListPanel();
}

function handleCreateDrawerVisibleChange(nextVisible: boolean) {
  if (!nextVisible && createDialogVisible.value) {
    void requestCloseCreateDrawer();
  }
}

async function handleAttachmentSelectFiles(files: File[]) {
  if (!files.length) return;
  const compressed = await smartCompressFiles(files);
  await handleAttachmentUpload(
    compressed.map((entry) => ({
      raw: entry.file,
      name: entry.file.name
    }))
  );
}

async function handleAttachmentUpload(files: UploadFile[]) {
  if (!canCreateAny.value || !files.length) return;
  if (!formProjectId.value) {
    formError.value = "请先选择所属项目，再上传急付依据附件。";
    return;
  }
  uploadingAttachment.value = true;
  formError.value = "";
  try {
    for (const item of files) {
      if (!item.raw) continue;
      if (uploadedAttachments.value.length >= 10) {
        formError.value = "急付依据附件最多上传 10 份。";
        break;
      }
      const uploaded = await uploadTemporaryContractAdvanceAttachment(
        formProjectId.value,
        item.raw,
        item.name || item.raw.name || "急付附件"
      );
      if (!uploadedAttachments.value.some((f) => f.id === uploaded.id)) {
        uploadedAttachments.value.push(uploaded);
      }
      localAttachmentFiles.value = {
        ...localAttachmentFiles.value,
        [uploaded.id]: item.raw
      };
    }
  } catch (error) {
    formError.value = formatUnknownApiError(error, "上传急付依据附件失败");
  } finally {
    uploadingAttachment.value = false;
  }
}

function removeAttachment(fileId: string) {
  uploadedAttachments.value = uploadedAttachments.value.filter((f) => f.id !== fileId);
  const nextLocal = { ...localAttachmentFiles.value };
  delete nextLocal[fileId];
  localAttachmentFiles.value = nextLocal;
  void discardUnlinkedPrivateFileWithCapability(fileId);
}

async function submitCreate() {
  if (!canCreateAny.value) return;
  formError.value = "";
  if (!formProjectId.value) {
    formError.value = "请选择所属项目。";
    return;
  }
  if (!formPayerCompanyId.value) {
    formError.value = "请选择我方付款主体公司。";
    return;
  }
  if (!formPayeeName.value.trim()) {
    formError.value = "请填写或选择收款方名称。";
    return;
  }
  if (!formSummary.value.trim()) {
    formError.value = "请填写拟签合同事项。";
    return;
  }
  if (!formUrgencyReason.value.trim()) {
    formError.value = "请填写未签合同急付原因。";
    return;
  }
  if (!formExpectedSignDate.value.trim()) {
    formError.value = "请选择预计补签合同日期。";
    return;
  }
  if (!uploadedAttachments.value.length) {
    formError.value = "请至少上传 1 份急付依据附件（如报价单、请示或沟通确认）。";
    return;
  }

  let requestedAmountCents: string;
  try {
    requestedAmountCents = yuanTextToCentsText(formAmountYuan.value.trim());
    if (BigInt(requestedAmountCents) <= 0n) {
      throw new Error("申请金额必须大于 0 元");
    }
  } catch (error) {
    formError.value = formatUnknownApiError(error, "请填写正确的申请金额");
    return;
  }

  submitting.value = true;
  try {
    const created = await createTemporaryContractAdvance({
      projectId: formProjectId.value,
      payerCompanyEntityId: formPayerCompanyId.value,
      ...(formPartyId.value ? { payeeBusinessPartyId: formPartyId.value } : {}),
      payeeName: formPayeeName.value.trim(),
      ...(formPayeeCreditCode.value.trim()
        ? { payeeCreditCode: formPayeeCreditCode.value.trim() }
        : {}),
      ...(formPayeeBankName.value.trim()
        ? { payeeBankName: formPayeeBankName.value.trim() }
        : {}),
      ...(formPayeeBankAccount.value.trim()
        ? { payeeBankAccount: formPayeeBankAccount.value.trim() }
        : {}),
      expectedContractSummary: formSummary.value.trim(),
      urgencyReason: formUrgencyReason.value.trim(),
      expectedSignDate: formExpectedSignDate.value.trim(),
      requestedAmountCents,
      attachmentFileIds: uploadedAttachments.value.map((f) => f.id)
    });
    await formDraft.consumeDraft();
    refreshDraftListPanel();
    createDialogVisible.value = false;
    await router.push(`/待补合同暂付款/${encodeURIComponent(created.id)}`);
  } catch (error) {
    formError.value = formatUnknownApiError(error, "发起未签合同急付申请失败");
  } finally {
    submitting.value = false;
  }
}

watch([activeView, projectFilter, sortQueryParam], () => {
  void loadList();
});

function readDraftString(payload: Record<string, unknown>, key: string): string {
  const value = payload[key];
  return typeof value === "string" ? `${value}` : "";
}

function buildAdvanceDraftTitle(): string {
  const project = creatableProjects.value.find((p) => p.id === formProjectId.value);
  const parts: string[] = [];
  if (project?.name) parts.push(project.name);
  const payee = formPayeeName.value.trim();
  const summary = formSummary.value.trim();
  if (payee) {
    parts.push(payee.slice(0, 24));
  } else if (summary) {
    parts.push(summary.slice(0, 24));
  } else {
    parts.push("未签合同急付");
  }
  return parts.join(" · ");
}

function buildAdvanceDraftAmountText(): string | null {
  const raw = formAmountYuan.value.trim();
  if (!raw) return null;
  try {
    return formatCentsDisplay(yuanTextToCentsText(raw));
  } catch {
    return `¥${raw}`;
  }
}

function refreshDraftListPanel() {
  void draftListPanelRef.value?.refresh();
}

async function applyAdvanceDraft(draft: UserFormDraftDetail) {
  const payload = draft.payload ?? {};
  const warnings: string[] = [];
  draftRecheckWarnings.value = [];
  formError.value = "";
  partyBankAutoFillHint.value = "";

  await ensurePartyOptionsLoaded();

  const savedProjectId = readDraftString(payload, "projectId");
  const savedPayerCompanyId = readDraftString(payload, "payerCompanyId");
  const savedPartyId = readDraftString(payload, "partyId");
  const savedPayeeName = readDraftString(payload, "payeeName");
  const savedPayeeCreditCode = readDraftString(payload, "payeeCreditCode");
  const savedPayeeBankName = readDraftString(payload, "payeeBankName");
  const savedPayeeBankAccount = readDraftString(payload, "payeeBankAccount");
  const savedSummary = readDraftString(payload, "expectedContractSummary");
  const savedUrgencyReason = readDraftString(payload, "urgencyReason");
  const savedExpectedSignDate = readDraftString(payload, "expectedSignDate");
  const savedAmountYuan = readDraftString(payload, "requestedAmountYuan");

  restoringDraftForm = true;
  try {
    const matchedProject = savedProjectId
      ? creatableProjects.value.find((p) => p.id === savedProjectId) ?? null
      : null;

    if (savedProjectId && !matchedProject) {
      warnings.push("草稿原选项目已失效或当前账号不再具备发起权限，已切换默认项目，请核对所属项目与付款主体公司");
      formProjectId.value = creatableProjects.value[0]?.id ?? "";
      formPayerCompanyId.value =
        creatableProjects.value[0]?.participatingCompanies[0]?.companyEntityId ?? "";
    } else if (matchedProject) {
      formProjectId.value = matchedProject.id;
      const matchedCompany = savedPayerCompanyId
        ? matchedProject.participatingCompanies.find(
            (c) => c.companyEntityId === savedPayerCompanyId
          ) ?? null
        : null;
      if (savedPayerCompanyId && !matchedCompany) {
        warnings.push("草稿原选我方付款主体公司已不在该项目参与公司列表中，已自动切换默认公司，请核对");
        formPayerCompanyId.value = matchedProject.participatingCompanies[0]?.companyEntityId ?? "";
      } else {
        formPayerCompanyId.value =
          matchedCompany?.companyEntityId ??
          matchedProject.participatingCompanies[0]?.companyEntityId ??
          "";
      }
    } else {
      formProjectId.value = "";
      formPayerCompanyId.value = "";
    }

    if (savedPartyId) {
      const matchedParty = partyOptions.value.find((p) => p.id === savedPartyId) ?? null;
      if (!matchedParty) {
        warnings.push("草稿原选合作单位档案已停用或不存在，已保留原收款方名称，请核对收款方信息");
        formPartyId.value = "";
      } else {
        formPartyId.value = matchedParty.id;
        if (savedPayeeName && matchedParty.name !== savedPayeeName) {
          warnings.push("所选合作单位名称已变更，请核对收款方名称是否需要同步更新");
        }
      }
    } else {
      formPartyId.value = "";
    }

    formPayeeName.value = savedPayeeName;
    formPayeeCreditCode.value = savedPayeeCreditCode;
    formPayeeBankName.value = savedPayeeBankName;
    formPayeeBankAccount.value = savedPayeeBankAccount;
    formSummary.value = savedSummary;
    formUrgencyReason.value = savedUrgencyReason;
    formExpectedSignDate.value = savedExpectedSignDate;
    formAmountYuan.value = savedAmountYuan;

    const todayIso = todayBeijingDate();
    if (savedExpectedSignDate && savedExpectedSignDate < todayIso) {
      warnings.push("草稿中的预计补签合同日期早于今天，请确认是否需要调整预计补签日期");
    }

    uploadedAttachments.value = (draft.attachments ?? [])
      .filter((item) => item.slotKey === "attachment")
      .map((item) => ({
        id: item.fileId,
        originalName: item.originalName,
        sizeBytes: item.sizeBytes
      }));

    draftRecheckWarnings.value = warnings;
    await nextTick();
  } finally {
    restoringDraftForm = false;
  }
}

const formDraft = useServerFormDraft({
  formKey: "temporary_contract_advance",
  schemaVersion: 1,
  enabled: computed(() => createDialogVisible.value && canCreateAny.value),
  isSubmitting: submitting,
  autoRestoreFromRoute: false,
  getSnapshot: () => ({
    title: buildAdvanceDraftTitle(),
    amountText: buildAdvanceDraftAmountText(),
    projectId: formProjectId.value || null,
    payload: {
      projectId: formProjectId.value,
      payerCompanyId: formPayerCompanyId.value,
      partyId: formPartyId.value,
      payeeName: formPayeeName.value,
      payeeCreditCode: formPayeeCreditCode.value,
      payeeBankName: formPayeeBankName.value,
      payeeBankAccount: formPayeeBankAccount.value,
      expectedContractSummary: formSummary.value,
      urgencyReason: formUrgencyReason.value,
      expectedSignDate: formExpectedSignDate.value,
      requestedAmountYuan: formAmountYuan.value
    },
    attachments: uploadedAttachments.value.map((file) => ({
      slotKey: "attachment",
      fileId: file.id
    }))
  }),
  applyDraft: applyAdvanceDraft
});

watch(
  () => [route.query.projectId, route.query.project, route.query.q, route.query.keyword] as const,
  () => {
    const nextProjectId =
      readSingleRouteQuery(route.query, "projectId") || readSingleRouteQuery(route.query, "project");
    const nextKeyword =
      readSingleRouteQuery(route.query, "q") || readSingleRouteQuery(route.query, "keyword");
    if (nextProjectId !== projectFilter.value || nextKeyword !== keyword.value) {
      projectFilter.value = nextProjectId;
      keyword.value = nextKeyword;
      void loadList();
    }
  }
);

watch(
  () => readSingleRouteQuery(route.query, "draftId"),
  (nextDraftId) => {
    if (!optionsInitialized.value || !nextDraftId) return;
    if (nextDraftId === formDraft.draftId.value) return;
    void openCreateDrawerForDraft(nextDraftId);
  }
);

onMounted(async () => {
  await Promise.all([loadOptions(), loadList()]);
  optionsInitialized.value = true;
  const initialDraftId = readSingleRouteQuery(route.query, "draftId");
  if (initialDraftId) {
    await openCreateDrawerForDraft(initialDraftId);
  }
});
</script>

<template>
  <div class="temp-advance-page jg-responsive-ledger">
    <header class="temp-advance-header">
      <div class="temp-advance-header__copy">
        <h1 class="temp-advance-header__title">
          待补合同暂付款
        </h1>
        <p class="temp-advance-header__subtitle">
          合同未及签订时的受控急付特批台账：实付暂不确认项目成本，须通过「补签合同转挂 / 对方退款 / 审批转无合同费用」三种方式核销完成。
        </p>
      </div>
      <div class="temp-advance-header__actions">
        <t-button
          v-if="canCreateAny"
          theme="primary"
          @click="openCreateDrawer"
        >
          发起未签合同急付
        </t-button>
      </div>
    </header>

    <t-alert
      v-if="listData.summary.overdueCount > 0"
      theme="error"
      title="超期未补签红警提醒"
      :message="`当前有 ${listData.summary.overdueCount} 笔暂付款超过预计补签日期仍未核销完成，超期未核销总额 ${formatCentsDisplay(listData.summary.overdueBalanceTotalCents)}。同一项目对同一收款方在超期单据核销前将自动拦截新增未签合同急付。`"
    />

    <JgFormDraftListPanel
      ref="draftListPanelRef"
      form-key="temporary_contract_advance"
      title="我的待补合同暂付款草稿"
      :active-draft-id="formDraft.draftId.value"
      @resume="handleResumeDraft"
    />

    <section
      class="temp-advance-kpi-grid"
      aria-label="暂付款汇总指标"
    >
      <t-card
        :bordered="true"
        class="temp-advance-kpi"
      >
        <div class="temp-advance-kpi__label">
          未核销暂付总额
        </div>
        <div class="temp-advance-kpi__value">
          {{ formatCentsDisplay(listData.summary.openBalanceTotalCents) }}
        </div>
        <div class="temp-advance-kpi__hint">
          待补签核销 {{ listData.summary.openUnsettledCount }} 笔
        </div>
      </t-card>

      <t-card
        :bordered="true"
        class="temp-advance-kpi"
        :class="{ 'temp-advance-kpi--danger': listData.summary.overdueCount > 0 }"
      >
        <div class="temp-advance-kpi__label">
          超期未补签红警
        </div>
        <div
          class="temp-advance-kpi__value"
          :class="{ 'temp-advance-text-danger': listData.summary.overdueCount > 0 }"
        >
          {{ listData.summary.overdueCount }} 笔
        </div>
        <div class="temp-advance-kpi__hint">
          超期余额 {{ formatCentsDisplay(listData.summary.overdueBalanceTotalCents) }}
        </div>
      </t-card>

      <t-card
        :bordered="true"
        class="temp-advance-kpi"
      >
        <div class="temp-advance-kpi__label">
          特批审批中
        </div>
        <div class="temp-advance-kpi__value">
          {{ listData.summary.pendingApprovalCount }} 笔
        </div>
        <div class="temp-advance-kpi__hint">
          按 4 岗依次审批
        </div>
      </t-card>

      <t-card
        :bordered="true"
        class="temp-advance-kpi"
      >
        <div class="temp-advance-kpi__label">
          已批准待财务实付
        </div>
        <div class="temp-advance-kpi__value">
          {{ listData.summary.pendingPaymentCount }} 笔
        </div>
        <div class="temp-advance-kpi__hint">
          财务打款并上传银行回单
        </div>
      </t-card>

      <t-card
        :bordered="true"
        class="temp-advance-kpi"
      >
        <div class="temp-advance-kpi__label">
          已核销完成
        </div>
        <div class="temp-advance-kpi__value">
          {{ listData.summary.closedCount }} 笔
        </div>
        <div class="temp-advance-kpi__hint">
          共 {{ listData.summary.totalCount }} 笔历史记录
        </div>
      </t-card>
    </section>

    <t-card
      :bordered="true"
      class="temp-advance-ledger-card"
    >
      <div class="temp-advance-toolbar">
        <t-tabs v-model="activeView">
          <t-tab-panel
            v-for="tab in viewTabs"
            :key="tab.value"
            :value="tab.value"
            :label="tab.label"
          />
        </t-tabs>

        <div class="temp-advance-filters">
          <t-select
            v-model="projectFilter"
            :options="projectFilterOptions"
            placeholder="按项目筛选"
            aria-label="按项目筛选"
            class="temp-advance-filter-select"
          />
          <t-input
            v-model="keyword"
            placeholder="搜索单号、收款方或拟签合同事项"
            aria-label="搜索单号、收款方或拟签合同事项"
            clearable
            class="temp-advance-filter-search"
            @enter="loadList"
            @clear="loadList"
          />
          <t-button
            variant="outline"
            @click="loadList"
          >
            搜索
          </t-button>
        </div>
      </div>

      <t-alert
        v-if="loadError"
        theme="error"
        :message="loadError"
        class="temp-advance-gap-bottom"
      />

      <t-empty
        v-if="!loading && sortedItems.length === 0"
        title="当前筛选条件下暂无待补合同暂付款记录"
        :description="canCreateAny ? '合同未及签订确需急付时，可点击下方按钮发起特批申请。' : '当前岗位为只读或审批查看，暂无可查阅的待补合同暂付款记录。'"
      >
        <template
          v-if="canCreateAny"
          #action
        >
          <t-button
            theme="primary"
            size="medium"
            @click="openCreateDrawer"
          >
            发起未签合同急付
          </t-button>
        </template>
      </t-empty>

      <JgLedgerTable
        v-else-if="!isCompact"
        scroll-mode="viewport"
        row-key="id"
        :data="sortedItems"
        :preferences="tablePrefs"
        :loading="loading"
        table-width-mode="wide"
        empty="当前筛选条件下暂无待补合同暂付款记录"
        @sort-change="handleTableSortChange"
        @reset-preferences="handleResetTablePreferences"
      >
        <template #toolbar-left>
          <span class="temp-advance-ledger-count">{{ ledgerCountText }}</span>
        </template>

        <template #code="{ row }">
          <JgBusinessRecordLink
            :new-tab="false"
            business-type="temporary_contract_advance"
            :record-id="row.id"
            :label="row.code"
            mono
          />
        </template>

        <template #payerCompanyNameSnapshot="{ row }">
          {{ row.payerCompanyNameSnapshot || "—" }}
        </template>

        <template #payeeNameSnapshot="{ row }">
          {{ row.payeeNameSnapshot || "—" }}
        </template>

        <template #expectedContractSummary="{ row }">
          <JgLedgerSummaryCell :text="row.expectedContractSummary" />
        </template>

        <template #urgencyReason="{ row }">
          <JgLedgerSummaryCell :text="row.urgencyReason" />
        </template>

        <template #expectedSignDate="{ row }">
          <div class="temp-advance-date-cell">
            <span>{{ row.expectedSignDate || "—" }}</span>
            <JgStatusTag
              v-if="row.isOverdue"
              :label="`超期 ${row.overdueDays} 天`"
              tone="danger"
              :dot="false"
            />
          </div>
        </template>

        <template #approvedOrRequested="{ row }">
          <span class="jg-money">
            {{ formatCentsDisplay(row.approvedAmountCents ?? row.requestedAmountCents) }}
          </span>
        </template>

        <template #paidAmountCents="{ row }">
          <span class="jg-money">{{ formatCentsDisplay(row.paidAmountCents) }}</span>
        </template>

        <template #openBalanceCents="{ row }">
          <span
            class="jg-money"
            :class="{ 'temp-advance-text-danger': row.isOverdue && row.openBalanceCents !== '0' }"
          >
            {{ formatCentsDisplay(row.openBalanceCents) }}
          </span>
        </template>

        <template #statusLabel="{ row }">
          <JgStatusTag
            :label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
            :tone="row.isOverdue ? 'danger' : statusTagTheme(row.status)"
            variant="dot"
          />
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

        <template #applicantName="{ row }">
          {{ row.applicantName || "—" }}
        </template>

        <template #createdAt="{ row }">
          <span class="jg-mono-code">{{ formatBeijingDateTime(row.createdAt) }}</span>
        </template>

        <template #updatedAt="{ row }">
          <span class="jg-mono-code">{{ formatBeijingDateTime(row.updatedAt) }}</span>
        </template>

        <template #actions="{ row }">
          <JgBusinessRecordLink
            :new-tab="false"
            business-type="temporary_contract_advance"
            :record-id="row.id"
            label="办理/查看"
          />
        </template>
      </JgLedgerTable>
      <div
        v-else
        class="jg-mobile-record-list"
      >
        <t-loading
          :loading="loading"
          text="正在读取暂付款记录…"
        >
          <div
            v-if="sortedItems.length"
            class="temp-advance-mobile-cards"
          >
            <JgMobileRecordCard
              v-for="row in sortedItems"
              :key="row.id"
              :title="row.expectedContractSummary || row.payeeNameSnapshot || row.code"
              :code="row.code"
              :subtitle="row.projectName || undefined"
              :status-label="row.isOverdue
                ? `${sanitizeLedgerDisplayText(row.statusLabel, '—')}（超期 ${row.overdueDays} 天）`
                : sanitizeLedgerDisplayText(row.statusLabel, '—')"
              :status-tone="row.isOverdue ? 'danger' : statusTagTheme(row.status)"
              :risk="row.isOverdue"
              :amount-cents="row.approvedAmountCents ?? row.requestedAmountCents"
              amount-label="特批/申请金额"
              :secondary-amounts="mobileAdvanceSecondaryAmounts(row)"
              :parties="{
                payerName: row.payerCompanyNameSnapshot,
                payeeName: row.payeeNameSnapshot,
                payerLabel: '付款公司',
                payeeLabel: '收款方'
              }"
              :facts="mobileAdvanceFacts(row)"
              primary-action-label="办理/查看"
              :primary-action-to="resolveBusinessRecordRoute('temporary_contract_advance', row.id)"
            />
          </div>
          <t-empty
            v-else-if="!loading"
            title="当前条件下暂无暂付款记录"
            description="可调整上方项目、状态或关键词筛选后重试。"
          />
        </t-loading>
      </div>
    </t-card>

    <t-dialog
      :visible="createDialogVisible"
      attach="body"
      header="发起未签合同急付特批"
      width="min(640px, 94vw)"
      placement="center"
      :close-on-overlay-click="false"
      @close="requestCloseCreateDrawer"
      @update:visible="handleCreateDrawerVisibleChange"
    >
      <div class="temp-advance-form">
        <JgFormDraftBar
          :draft="formDraft"
          compact
          @saved="refreshDraftListPanel"
          @overwritten="refreshDraftListPanel"
        />

        <t-alert
          v-if="draftRecheckWarnings.length"
          theme="warning"
          title="草稿恢复复检提醒"
          :message="draftRecheckWarnings.join('；')"
        />

        <t-alert
          theme="warning"
          title="受控特批规则"
          message="提交后将按「项目经理 → 合同部主管 → 财务主管 → 董事长/总经理（任一人审批）」依次审批，全部通过后方可付款。实付仅记项目往来、不提前确认成本；超过预计补签日未核销将红警并拦截本项目对同一收款方的新增急付。"
        />

        <t-alert
          v-if="formError"
          theme="error"
          :message="formError"
        />

        <div class="temp-advance-field">
          <span class="temp-advance-field__label">所属项目 <b aria-hidden="true">*</b></span>
          <t-select
            v-model="formProjectId"
            placeholder="请选择项目"
            :options="creatableProjects.map((p) => ({ label: `${p.code} ${p.name}`, value: p.id }))"
          />
        </div>

        <div class="temp-advance-field">
          <span class="temp-advance-field__label">我方付款主体公司 <b aria-hidden="true">*</b></span>
          <t-select
            v-model="formPayerCompanyId"
            placeholder="请选择我方付款公司"
            :options="selectedProjectCompanies.map((c) => ({ label: c.name, value: c.companyEntityId }))"
          />
        </div>

        <div class="temp-advance-field">
          <span class="temp-advance-field__label">从合作单位档案选择收款方（可选）</span>
          <t-select
            :model-value="formPartyId"
            filterable
            clearable
            placeholder="可搜索已有合作单位自动带出名称，或直接在下方手填"
            :options="partyOptions.map((p) => ({ label: p.name, value: p.id }))"
            @change="handlePartySelect"
          />
        </div>

        <div class="temp-advance-field">
          <span class="temp-advance-field__label">收款方名称 <b aria-hidden="true">*</b></span>
          <t-input
            v-model="formPayeeName"
            placeholder="填写收款单位全称或收款个人姓名"
            :maxlength="120"
          />
        </div>

        <div class="temp-advance-two-col">
          <div class="temp-advance-field">
            <span class="temp-advance-field__label">统一社会信用代码（可选）</span>
            <t-input
              v-model="formPayeeCreditCode"
              placeholder="单位收款方建议填写"
              :maxlength="64"
            />
          </div>
          <div class="temp-advance-field">
            <span class="temp-advance-field__label">预计补签合同日期 <b aria-hidden="true">*</b></span>
            <t-date-picker
              v-model="formExpectedSignDate"
              value-type="YYYY-MM-DD"
              placeholder="选择预计补签日期"
            />
          </div>
        </div>

        <div class="temp-advance-two-col">
          <div class="temp-advance-field">
            <span class="temp-advance-field__label">收款开户行（可选）</span>
            <t-input
              v-model="formPayeeBankName"
              placeholder="例如：中国建设银行贵阳支行"
              :maxlength="120"
            />
          </div>
          <div class="temp-advance-field">
            <span class="temp-advance-field__label">收款银行账号（可选）</span>
            <t-input
              v-model="formPayeeBankAccount"
              placeholder="填写打款账号"
              :maxlength="64"
            />
          </div>
        </div>
        <p
          v-if="partyBankAutoFillHint"
          class="temp-advance-bank-hint"
          role="status"
        >
          {{ partyBankAutoFillHint }}
        </p>

        <div class="temp-advance-field">
          <span class="jg-field-label">申请急付金额<span class="jg-required-mark" aria-hidden="true">*</span></span>
          <JgMoneyInput
            v-model="formAmountYuan"
            unit="yuan"
            aria-label="申请急付金额"
            placeholder="0.00"
            required
          />
        </div>

        <div class="temp-advance-field">
          <span class="temp-advance-field__label">拟签合同事项 <b aria-hidden="true">*</b></span>
          <t-input
            v-model="formSummary"
            placeholder="例如：3#楼抢工钢筋采购合同（待走用印）"
            :maxlength="500"
          />
        </div>

        <div class="temp-advance-field">
          <span class="temp-advance-field__label">未签合同急付原因 <b aria-hidden="true">*</b></span>
          <t-textarea
            v-model="formUrgencyReason"
            placeholder="说明为何来不及签完合同必须先行打款，以及补签安排"
            :maxlength="1000"
            :autosize="{ minRows: 3, maxRows: 5 }"
          />
        </div>

        <div class="temp-advance-field">
          <span class="temp-advance-field__label">急付依据附件（至少 1 份，如报价单、请示或沟通确认） <b aria-hidden="true">*</b></span>
          <JgFileUploader
            :model-value="[]"
            variant="compact"
            multiple
            :max="10"
            :accept="TEMP_ADVANCE_ATTACHMENT_ACCEPT"
            :disabled="uploadingAttachment || !formProjectId"
            :disabled-reason="!formProjectId ? '请先在上方选择所属项目，再上传急付依据附件。' : ''"
            :defer-upload="true"
            :show-gallery="false"
            select-button-text="上传急付依据附件"
            hint="支持 PDF、图片、Word、Excel，支持拖拽或粘贴上传（最多 10 份）"
            @select-files="handleAttachmentSelectFiles"
          />
          <JgInlineFileGallery
            v-if="uploadedAttachmentGalleryItems.length"
            :items="uploadedAttachmentGalleryItems"
            :confirm-remove="false"
            pdf-preview-mode="dialog"
            :busy="uploadingAttachment"
            preview-reason="急付依据附件在线预览"
            @remove="removeAttachment"
          />
        </div>
      </div>

      <template #footer>
        <div class="temp-advance-dialog-footer">
          <t-button
            variant="outline"
            :disabled="submitting"
            @click="requestCloseCreateDrawer"
          >
            取消
          </t-button>
          <t-button
            variant="outline"
            :loading="formDraft.status.value === 'saving'"
            :disabled="submitting || uploadingAttachment || formDraft.status.value === 'conflict'"
            @click="handleSaveDraftAndStartNext"
          >
            存稿并录下一笔
          </t-button>
          <t-button
            theme="primary"
            :loading="submitting"
            @click="submitCreate"
          >
            提交审批
          </t-button>
        </div>
      </template>
    </t-dialog>
  </div>
</template>

<style scoped>
.temp-advance-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  width: 100%;
  min-width: 0;
  gap: var(--jg-space-lg);
}

.temp-advance-page > * {
  min-width: 0;
}

.temp-advance-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--jg-space-md);
  min-width: 0;
}

.temp-advance-header__copy {
  flex: 1 1 var(--jg-layout-detail-action-min-width);
  min-width: 0;
}

.temp-advance-header__title {
  margin: 0;
  font-size: var(--jg-font-size-page-title);
  color: var(--jg-color-text-primary);
}

.temp-advance-header__subtitle {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.temp-advance-header__actions {
  display: flex;
  flex-wrap: wrap;
  flex-shrink: 0;
  gap: var(--jg-space-sm);
}

.temp-advance-kpi-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  min-width: 0;
}

.temp-advance-kpi {
  min-width: 0;
}

.temp-advance-kpi :deep(.t-card__body) {
  min-width: 0;
}

@media (max-width: 1280px) {
  .temp-advance-kpi :deep(.t-card__body) {
    padding: var(--jg-space-sm) var(--jg-space-md);
  }
}

@media (max-width: 1023px) {
  .temp-advance-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .temp-advance-kpi:first-child {
    grid-column: 1 / -1;
  }
}

.temp-advance-ledger-card {
  width: 100%;
  max-width: 100%;
  min-width: 0;
}

.temp-advance-ledger-card :deep(.t-card__body) {
  min-width: 0;
  max-width: 100%;
}

.temp-advance-kpi--danger {
  border-color: var(--jg-color-danger);
  background: var(--jg-color-bg-danger-soft);
}

.temp-advance-kpi__label {
  font-size: var(--jg-font-size-summary-label);
  color: var(--jg-color-text-secondary);
}

.temp-advance-bank-hint {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.temp-advance-kpi__value {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.temp-advance-kpi__hint {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.temp-advance-text-danger {
  color: var(--jg-color-danger);
  font-weight: var(--jg-font-weight-semibold);
}

.temp-advance-toolbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
  min-width: 0;
}

.temp-advance-toolbar > * {
  min-width: 0;
}

.temp-advance-filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  align-items: center;
  min-width: 0;
}

.temp-advance-filter-select {
  width: var(--jg-export-control-width);
  max-width: 100%;
}

.temp-advance-filter-search {
  width: var(--jg-layout-filter-keyword-width);
  max-width: 100%;
}

.temp-advance-gap-bottom {
  margin-bottom: var(--jg-space-md);
}

.temp-advance-ledger-count {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.temp-advance-date-cell {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.temp-advance-form {
  display: grid;
  gap: var(--jg-space-md);
}

.temp-advance-field {
  display: grid;
  gap: var(--jg-space-xs);
}

.temp-advance-field__label {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.temp-advance-field__label b {
  color: var(--jg-color-danger);
}

.temp-advance-two-col {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-md);
}

.temp-advance-file-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  margin-top: var(--jg-space-xs);
}

.temp-advance-file-item {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
}

.temp-advance-dialog-footer {
  display: flex; flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}

.temp-advance-mobile-cards { display: grid; gap: var(--jg-space-sm); min-width: 0; }
</style>
