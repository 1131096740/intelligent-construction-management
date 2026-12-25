<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { type TableSort } from "tdesign-vue-next";
import { toastError, toastSuccess } from "../../lib/feedback-toast";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/private-file.api";
import { getActiveStoreRegistry } from "../../stores/reactive-store";

import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import JgPageHeader from "../../components/JgPageHeader.vue";
import BusinessMobileCards from "../../components/BusinessMobileCards.vue";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgFullscreenActionPage from "../../components/JgFullscreenActionPage.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { resolveBusinessRecordRoute } from "../../lib/business-record-route";
import { formatBeijingDateTime, todayBeijingDate } from "../../lib/date-display";
import {
  clearRouteQueryKeys,
  readSingleRouteQuery
} from "../../lib/new-tab-navigation";
import CashRestrictionEntryActions from "../necessary-expense-reserves/components/CashRestrictionEntryActions.vue";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { formatUnknownApiError } from "../../api/error-message";
import {
  abandonProjectFundDisputeEntry,
  deleteProjectFundDisputeDraft,
  fetchProjectFundDisputeCapabilities,
  fetchProjectFundDisputeWorkbench,
  saveProjectFundDisputeDraft,
  transitionProjectFundDispute,
  withdrawProjectFundDisputeEntry,
  type ProjectFundDisputeCapabilities,
  type ProjectFundDisputeEntryReadModel,
  type ProjectFundDisputeReadModel
} from "../../api/project-fund-dispute.api";
import {
  fetchProjects,
  uploadPrivateFile,
  type ProjectOptionReadModel
} from "../../api/core-flow-read.api";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode,
  type ProjectOperatingProfileReadModel
} from "../../api/project-operating-profile.api";
import {
  projectFundDisputeEntryKindLabels,
  projectFundDisputeStatusLabels
} from "./project-fund-dispute.state";
import {
  buildProjectFundDisputeRows,
  DEFAULT_PROJECT_FUND_DISPUTE_SORT,
  PROJECT_FUND_DISPUTE_COLUMNS,
  resolveNextProjectFundDisputeSort,
  sortProjectFundDisputeRows,
  type ProjectFundDisputeTableRow
} from "./project-fund-dispute-list.config";
import { centsTextToYuanText, formatCentsDisplay, yuanTextToCentsText } from "../../lib/money";

const emptyCapabilities: ProjectFundDisputeCapabilities = {
  read: false,
  prepare: false,
  submit: false,
  attest: false,
  confirm: false,
  return: false
};
const route = useRoute();
const router = useRouter();
const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const routeRecordId = computed(() => readSingleRouteQuery(route.query, "recordId"));
const loading = ref(false);
const isCompact = useCompactViewport();
const submitting = ref(false);
const errorMessage = ref("");
const draftErrorMessage = ref("");
const actionErrorMessage = ref("");
const projects = ref<ProjectOptionReadModel[]>([]);
const selectedProjectId = ref(readSingleRouteQuery(route.query, "projectId"));
const keyword = ref("");
const statusFilter = ref("");
const profile = ref<ProjectOperatingProfileReadModel | null>(null);
const disputes = ref<ProjectFundDisputeReadModel[]>([]);
const capabilities = ref<ProjectFundDisputeCapabilities>({ ...emptyCapabilities });
const draftVisible = ref(false);
const actionVisible = ref(false);
const withdrawVisible = ref(false);
const withdrawErrorMessage = ref("");
const evidenceFiles = ref<Array<{ raw?: File; name?: string }>>([]);
const editingEntry = ref<ProjectFundDisputeEntryReadModel | null>(null);
const actionEntry = ref<ProjectFundDisputeEntryReadModel | null>(null);
const withdrawEntryTarget = ref<ProjectFundDisputeTableRow | null>(null);
const pendingAction = ref<"submit" | "attest" | "confirm" | "return">("submit");

const draft = reactive({
  disputeId: "",
  entryId: "",
  businessCode: "",
  disputeKind: "upstream",
  counterpartyKind: "organization",
  counterpartyId: "",
  counterpartyNameSnapshot: "",
  basisKind: "written_evidence",
  basisBusinessIdOrEvidenceSha256: "",
  referenceCode: "",
  fundHolderKind: "construction_enterprise",
  fundHolderId: "",
  entryKind: "establish",
  adjustsEntryId: "",
  amountYuan: "",
  occurredAt: "",
  evidenceFileId: "",
  evidenceSha256: "",
  disputeSummary: "",
  resolutionBasisSummary: "",
  revision: 0
});

const BASE_COUNTERPARTY_KIND_OPTIONS = [
  { value: "organization", label: "合作单位 / 机构" },
  { value: "person", label: "个人" },
  { value: "owner", label: "业主 / 发包方" },
  { value: "downstream_counterparty", label: "下游供应商 / 分包方" },
  { value: "participating_company", label: "我方参与公司" }
];
const BASE_BASIS_KIND_OPTIONS = [
  { value: "written_evidence", label: "书面协议或凭证" },
  { value: "contract", label: "合同或补充协议" },
  { value: "settlement", label: "已确认结算单" },
  { value: "official_notice", label: "通知函或行政/司法文书" },
  { value: "meeting_minutes", label: "会议纪要或审批决议" }
];
const counterpartyKindOptions = computed(() => {
  const current = draft.counterpartyKind.trim();
  if (current && !BASE_COUNTERPARTY_KIND_OPTIONS.some((option) => option.value === current)) {
    return [...BASE_COUNTERPARTY_KIND_OPTIONS, { value: current, label: current }];
  }
  return BASE_COUNTERPARTY_KIND_OPTIONS;
});
const basisKindOptions = computed(() => {
  const current = draft.basisKind.trim();
  if (current && !BASE_BASIS_KIND_OPTIONS.some((option) => option.value === current)) {
    return [...BASE_BASIS_KIND_OPTIONS, { value: current, label: current }];
  }
  return BASE_BASIS_KIND_OPTIONS;
});

const projectOptions = computed(() => projects.value.map((project) => ({
  value: project.id,
  label: `${project.code} · ${project.name}`
})));
const isSelfOperatedProject = computed(
  () => resolveProjectContractingMode(profile.value) === "self_operated"
);
const disputeKindOptions = computed(() => {
  const options = [
    { value: "upstream", label: "上游已收项目资金争议" },
    { value: "downstream", label: "下游已持有项目资金争议" },
    { value: "inter_subject", label: "施工企业与参与公司资金归属争议" },
    { value: "external_restriction", label: "司法、行政或其他外部限制" }
  ];
  return isSelfOperatedProject.value
    ? options.filter((option) => option.value !== "inter_subject")
    : options;
});
const holderOptions = computed(() => {
  if (!profile.value) return [];
  const construction = !isSelfOperatedProject.value && profile.value.constructionEnterprise
    ? [{
        value: `construction_enterprise:${profile.value.constructionEnterprise.businessPartyVersionId}`,
        label: `施工企业 · ${profile.value.constructionEnterprise.name}`
      }]
    : [];
  return [
    ...construction,
    ...profile.value.participatingCompanies
      .filter((company) => company.status === "active" || company.status === "scheduled_active")
      .map((company) => ({
        value: `participating_company:${company.companyEntityId}`,
        label: `参与公司 · ${company.companyName}`
      }))
  ];
});
const confirmedIncreaseOptions = computed(() =>
  disputes.value
    .filter((dispute) => !draft.disputeId || dispute.id === draft.disputeId)
    .flatMap((dispute) =>
      dispute.entries
        .filter((entry) => entry.status === "confirmed" && ["establish", "increase"].includes(entry.entryKind))
        .map((entry) => ({
          value: entry.id,
          label: `${dispute.businessCode} · 第 ${entry.sequenceNo} 笔 · ${formatCentsDisplay(entry.amountCents)}`
        }))
    )
);

watch(
  () => draft.entryKind,
  (nextKind) => {
    if (nextKind !== "release" && nextKind !== "technical_reversal") {
      draft.adjustsEntryId = "";
    }
  }
);
const rows = computed<ProjectFundDisputeTableRow[]>(() =>
  buildProjectFundDisputeRows(disputes.value, capabilities.value, profile.value, auth?.user?.id)
);
const tablePrefs = useTablePreferences<ProjectFundDisputeTableRow>({
  pageId: "project-fund-dispute-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: PROJECT_FUND_DISPUTE_COLUMNS,
  defaultSort: DEFAULT_PROJECT_FUND_DISPUTE_SORT
});
const lastActiveSort = ref(
  tablePrefs.sort.value ?? { ...DEFAULT_PROJECT_FUND_DISPUTE_SORT }
);
watch(
  () => tablePrefs.storageKey.value,
  () => {
    lastActiveSort.value =
      tablePrefs.sort.value ?? { ...DEFAULT_PROJECT_FUND_DISPUTE_SORT };
  }
);
function handleTableSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectFundDisputeSort(nextSort, lastActiveSort.value);
  lastActiveSort.value = resolved;
  tablePrefs.setSort(resolved);
}
function handleResetTablePreferences() {
  lastActiveSort.value = { ...DEFAULT_PROJECT_FUND_DISPUTE_SORT };
}
const selectedEntryId = ref("");
const detailVisible = ref(false);
const selectedDetail = ref<HTMLElement>();
const selectedRow = computed(() => rows.value.find((row) => row.id === selectedEntryId.value));
const selectedSubject = computed(() => disputes.value.find((item) => item.id === selectedRow.value?.disputeId));
const holderName = computed(() => {
  if (selectedRow.value?.custodianCompanyName) return selectedRow.value.custodianCompanyName;
  const subject = selectedSubject.value;
  if (!subject) return "未显示";
  if (subject.fundHolderKind === "construction_enterprise") {
    const holder = profile.value?.constructionEnterprise;
    return holder?.businessPartyVersionId === subject.fundHolderId ? holder.name : "施工企业（原档案）";
  }
  return profile.value?.participatingCompanies.find((company) => company.companyEntityId === subject.fundHolderId)?.companyName ??
    "参与公司（原档案）";
});
const mobileCards = computed(() => sortedFilteredRows.value.map((row) => ({
  id: row.id,
  title: row.disputeSummary,
  code: row.businessCode,
  meta: row.counterpartyNameSnapshot,
  status: projectFundDisputeStatusLabels[row.status],
  amount: formatCentsDisplay(row.amountCents),
  facts: [
    { label: "经办人", value: row.handlerName || "—" },
    { label: "变化类型", value: projectFundDisputeEntryKindLabels[row.entryKind] },
    { label: "提交时间", value: formatBeijingDateTime(row.createdAt) }
  ],
  nextAction: "查看详情",
  to: resolveBusinessRecordRoute("project_fund_dispute", row.id, {
    projectId: selectedProjectId.value
  })
})));

async function selectEntry(id: string) {
  selectedEntryId.value = id;
  detailVisible.value = true;
  await nextTick();
  selectedDetail.value?.focus();
}

const evidenceDownloading = ref(false);
async function downloadDisputeEvidenceWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前账号无权下载该证据附件");
  return downloadPrivateFileByTicket(fileId, body);
}

async function downloadDisputeEvidence(entry: ProjectFundDisputeEntryReadModel & { businessCode?: string }) {
  if (!entry.evidenceFileId || evidenceDownloading.value) return;
  evidenceDownloading.value = true;
  try {
    await downloadDisputeEvidenceWithCapability(entry.evidenceFileId, {
      downloadReason: `争议冻结资金 ${entry.businessCode ?? entry.id} 证据附件下载`
    });
  } catch (failure) {
    toastError(formatUnknownApiError(failure, "证据附件下载失败"));
  } finally {
    evidenceDownloading.value = false;
  }
}

function closeEntryDetail() {
  detailVisible.value = false;
  selectedEntryId.value = "";
  clearRouteQueryKeys(router, route, ["recordId"]);
}

function findMatchingEntryId(
  items: ProjectFundDisputeReadModel[],
  targetId: string
): string | null {
  for (const item of items) {
    const direct = item.entries.find((entry) => entry.id === targetId);
    if (direct) return direct.id;
  }
  const byDispute = items.find((item) => item.id === targetId);
  const latestEntry = byDispute?.entries.at(-1);
  return latestEntry ? latestEntry.id : null;
}

function syncRecordIdFromRoute(): boolean {
  const targetId = routeRecordId.value;
  if (!targetId) return false;
  const matchedEntryId = findMatchingEntryId(disputes.value, targetId);
  if (matchedEntryId) {
    selectedEntryId.value = matchedEntryId;
    detailVisible.value = true;
    return true;
  }
  return false;
}

async function resolveDeepLinkedRecord(targetId: string, allowCrossProjectSearch: boolean) {
  if (syncRecordIdFromRoute()) return;
  if (allowCrossProjectSearch) {
    for (const candidate of projects.value) {
      if (candidate.id === selectedProjectId.value) continue;
      try {
        const workbench = await fetchProjectFundDisputeWorkbench(candidate.id);
        const matchedEntryId = findMatchingEntryId(workbench.disputes, targetId);
        if (matchedEntryId) {
          selectedProjectId.value = candidate.id;
          disputes.value = workbench.disputes;
          capabilities.value = workbench.capabilities;
          profile.value = await fetchProjectOperatingProfile(candidate.id);
          selectedEntryId.value = matchedEntryId;
          detailVisible.value = true;
          return;
        }
      } catch {
        // Ignore unauthorized or failed project probe and continue searching remaining visible projects.
      }
    }
  }
  errorMessage.value = "未找到对应的争议资金记录，可能无查看权限或记录不存在。";
}

watch(
  [routeRecordId, () => readSingleRouteQuery(route.query, "projectId")],
  async ([nextRecordId, nextProjectId], [prevRecordId, prevProjectId]) => {
    if (!nextRecordId) return;
    if (nextRecordId === prevRecordId && nextProjectId === prevProjectId) return;
    actionVisible.value = false;
    actionErrorMessage.value = "";
    actionEntry.value = null;
    withdrawVisible.value = false;
    withdrawErrorMessage.value = "";
    draftVisible.value = false;
    errorMessage.value = "";
    if (nextProjectId && nextProjectId !== selectedProjectId.value) {
      selectedProjectId.value = nextProjectId;
      await loadWorkbench();
    }
    await resolveDeepLinkedRecord(nextRecordId, !nextProjectId);
  }
);

function selectEntryAction(
  row: typeof rows.value[number],
  action: "edit" | "increase" | "submit" | "withdraw" | "abandon" | "attest" | "confirm" | "return"
) {
  if (action === "edit") openEdit(row);
  else if (action === "increase") openIncrease(disputes.value.find((item) => item.id === row.disputeId)!);
  else if (action === "withdraw") openWithdrawDialog(row);
  else if (action === "abandon") void handleAbandonEntry(row);
  else openAction(row, action);
}

function statusTagTheme(
  status: ProjectFundDisputeEntryReadModel["status"]
): "success" | "danger" | "warning" | "default" {
  if (status === "confirmed") return "success";
  if (status === "returned") return "danger";
  if (status === "abandoned" || status === "cancelled") return "default";
  return "warning";
}

function broadcastWorkItemsSync() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("jg-work-items-sync"));
  }
}

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = withdrawEntryTarget.value;
  if (!row) return [];
  return [
    { label: "业务编号", value: `${row.businessCode} · 第 ${row.sequenceNo} 笔` },
    { label: "争议相对方", value: row.counterpartyNameSnapshot || "—" },
    { label: "金额（元）", value: formatCentsDisplay(row.amountCents), emphasis: true }
  ];
});

function openWithdrawDialog(row: ProjectFundDisputeTableRow) {
  withdrawErrorMessage.value = "";
  withdrawEntryTarget.value = row;
  withdrawVisible.value = true;
}

async function withdrawProjectFundDisputeEntryWithCapability(
  entryId: string,
  payload: Parameters<typeof withdrawProjectFundDisputeEntry>[1]
) {
  const capability = await fetchProjectFundDisputeCapabilities(selectedProjectId.value);
  const operationAllowed = capability.prepare;
  if (!operationAllowed) throw new Error("当前岗位没有撤回争议冻结资金权限");
  return withdrawProjectFundDisputeEntry(entryId, payload);
}

async function abandonProjectFundDisputeEntryWithCapability(
  entryId: string,
  payload: Parameters<typeof abandonProjectFundDisputeEntry>[1]
) {
  const capability = await fetchProjectFundDisputeCapabilities(selectedProjectId.value);
  const operationAllowed = capability.prepare;
  if (!operationAllowed) throw new Error("当前岗位没有放弃争议冻结资金草稿权限");
  return abandonProjectFundDisputeEntry(entryId, payload);
}

async function confirmWithdrawEntry(reason: string) {
  const row = withdrawEntryTarget.value;
  if (!row || submitting.value) return;
  withdrawErrorMessage.value = "";
  submitting.value = true;
  try {
    await withdrawProjectFundDisputeEntryWithCapability(row.id, {
      expectedRevision: row.revision,
      expectedFingerprint: row.fingerprint,
      idempotencyKey: crypto.randomUUID(),
      ...(reason ? { reason } : {})
    });
    withdrawVisible.value = false;
    withdrawEntryTarget.value = null;
    await loadWorkbench();
    broadcastWorkItemsSync();
    await toastSuccess("争议冻结资金已撤回至草稿，可修改后重新提交或放弃");
  } catch (error) {
    withdrawErrorMessage.value = formatUnknownApiError(error, "撤回争议冻结资金失败");
  } finally {
    submitting.value = false;
  }
}

async function handleAbandonEntry(row: ProjectFundDisputeEntryReadModel) {
  if (submitting.value) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    await abandonProjectFundDisputeEntryWithCapability(row.id, {
      expectedRevision: row.revision,
      expectedFingerprint: row.fingerprint,
      idempotencyKey: crypto.randomUUID()
    });
    await loadWorkbench();
    broadcastWorkItemsSync();
    await toastSuccess("争议冻结资金草稿已放弃");
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "放弃争议冻结资金草稿失败");
  } finally {
    submitting.value = false;
  }
}

const actionTitle = computed(() => ({
  submit: "提交争议冻结资金",
  attest: "见证争议冻结资金",
  confirm: "确认进入正式经营账",
  return: "退回争议冻结资金"
}[pendingAction.value]));
const actionDescription = computed(() => ({
  submit: "提交后会锁定本次金额、依据、业务日期和附件，后续复核确认将以本次内容为准。",
  attest: "项目经理或合同部主管独立见证争议、实际持有主体和金额依据真实存在；见证人必须与准备人不同。",
  confirm: "财务部主管确认后将同步追加正式现金限制分录，但不会形成成本、应付或资金移动。",
  return: "退回后会保留本次修改记录，财务修改后可重新提交。"
}[pendingAction.value]));

onMounted(loadInitial);

async function loadInitial() {
  loading.value = true;
  const hasExplicitProjectQuery = Boolean(readSingleRouteQuery(route.query, "projectId"));
  try {
    projects.value = await fetchProjects();
    selectedProjectId.value ||= projects.value[0]?.id ?? "";
    await loadWorkbench();
    if (routeRecordId.value) {
      await resolveDeepLinkedRecord(routeRecordId.value, !hasExplicitProjectQuery);
    }
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "加载争议冻结资金失败");
  } finally {
    loading.value = false;
  }
}

async function loadWorkbench() {
  if (!selectedProjectId.value) return;
  const [workbench, projectProfile] = await Promise.all([
    fetchProjectFundDisputeWorkbench(selectedProjectId.value),
    fetchProjectOperatingProfile(selectedProjectId.value)
  ]);
  disputes.value = workbench.disputes;
  capabilities.value = workbench.capabilities;
  profile.value = projectProfile;
  syncRecordIdFromRoute();
}

async function changeProject() {
  detailVisible.value = false;
  selectedEntryId.value = "";
  clearRouteQueryKeys(router, route, ["recordId"]);
  disputes.value = [];
  profile.value = null;
  capabilities.value = { ...emptyCapabilities };
  loading.value = true;
  errorMessage.value = "";
  try {
    await loadWorkbench();
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "切换项目失败");
  } finally {
    loading.value = false;
  }
}

function resetDraft() {
  draftErrorMessage.value = "";
  Object.assign(draft, {
    disputeId: "",
    entryId: "",
    businessCode: "",
    disputeKind: "upstream",
    counterpartyKind: "organization",
    counterpartyId: "",
    counterpartyNameSnapshot: "",
    basisKind: "written_evidence",
    basisBusinessIdOrEvidenceSha256: "",
    referenceCode: "",
    fundHolderKind: isSelfOperatedProject.value ? "participating_company" : "construction_enterprise",
    fundHolderId: "",
    entryKind: "establish",
    adjustsEntryId: "",
    amountYuan: "",
    occurredAt: todayBeijingDate(),
    evidenceFileId: "",
    evidenceSha256: "",
    disputeSummary: "",
    resolutionBasisSummary: "",
    revision: 0
  });
  const firstHolder = holderOptions.value[0]?.value;
  if (firstHolder) chooseHolder(firstHolder);
  editingEntry.value = null;
  evidenceFiles.value = [];
}

function openCreate() {
  resetDraft();
  draftVisible.value = true;
}

function openIncrease(dispute: ProjectFundDisputeReadModel) {
  resetDraft();
  draft.disputeId = dispute.id;
  draft.businessCode = dispute.businessCode;
  draft.disputeKind = dispute.disputeKind;
  draft.counterpartyKind = dispute.counterpartyKind;
  draft.counterpartyId = dispute.counterpartyId;
  draft.counterpartyNameSnapshot = dispute.counterpartyNameSnapshot;
  draft.basisKind = dispute.basisKind;
  draft.basisBusinessIdOrEvidenceSha256 = dispute.basisBusinessIdOrEvidenceSha256;
  draft.referenceCode = dispute.referenceCode;
  draft.fundHolderKind = dispute.fundHolderKind;
  draft.fundHolderId = dispute.fundHolderId;
  draft.entryKind = "increase";
  draftVisible.value = true;
}

function openEdit(entry: ProjectFundDisputeEntryReadModel) {
  const dispute = disputes.value.find((item) => item.id === entry.disputeId);
  if (!dispute) return;
  resetDraft();
  editingEntry.value = entry;
  Object.assign(draft, {
    disputeId: dispute.id,
    entryId: entry.id,
    businessCode: dispute.businessCode,
    disputeKind: dispute.disputeKind,
    counterpartyKind: dispute.counterpartyKind,
    counterpartyId: dispute.counterpartyId,
    counterpartyNameSnapshot: dispute.counterpartyNameSnapshot,
    basisKind: dispute.basisKind,
    basisBusinessIdOrEvidenceSha256: dispute.basisBusinessIdOrEvidenceSha256,
    referenceCode: dispute.referenceCode,
    fundHolderKind: dispute.fundHolderKind,
    fundHolderId: dispute.fundHolderId,
    entryKind: entry.entryKind,
    adjustsEntryId: entry.adjustsEntryId ?? "",
    amountYuan: centsTextToYuanText(entry.amountCents).replaceAll(",", ""),
    occurredAt: entry.occurredAt,
    evidenceFileId: entry.evidenceFileId,
    evidenceSha256: entry.evidenceSha256,
    disputeSummary: entry.disputeSummary,
    resolutionBasisSummary: entry.resolutionBasisSummary ?? "",
    revision: entry.revision
  });
  draftVisible.value = true;
}

function chooseHolder(value: string) {
  const [kind, ...id] = value.split(":");
  draft.fundHolderKind = kind;
  draft.fundHolderId = id.join(":");
}

async function uploadProjectFundDisputeEvidenceWithCapability(file: File, fileName: string) {
  const capability = await fetchProjectFundDisputeCapabilities(selectedProjectId.value);
  const operationAllowed = capability.prepare;
  if (!operationAllowed) throw new Error("当前岗位没有争议冻结资金权限");
  return uploadPrivateFile(file, fileName, crypto.randomUUID());
}

async function persistProjectFundDisputeDraftWithCapability(
  body: Parameters<typeof saveProjectFundDisputeDraft>[0]
) {
  const capability = await fetchProjectFundDisputeCapabilities(selectedProjectId.value);
  const operationAllowed = capability.prepare;
  if (!operationAllowed) throw new Error("当前岗位没有争议冻结资金权限");
  return saveProjectFundDisputeDraft(body);
}

async function saveDraft() {
  draftErrorMessage.value = "";
  const projectProfile = profile.value;
  const selfOperated = resolveProjectContractingMode(projectProfile) === "self_operated";
  const affiliateAssignmentId = selfOperated
    ? undefined
    : projectProfile?.constructionEnterprise?.assignmentId;
  if (!selfOperated && !affiliateAssignmentId) {
    draftErrorMessage.value = "项目尚未设置有效施工企业档案";
    return;
  }
  if (selfOperated && draft.disputeKind === "inter_subject") {
    draftErrorMessage.value = "自营总包项目无外部施工企业，不可选择施工企业与参与公司资金归属争议";
    return;
  }
  if (selfOperated && (draft.fundHolderKind === "construction_enterprise" || !draft.fundHolderId)) {
    draftErrorMessage.value = "自营总包项目请选择我方参与公司作为资金当前持有主体";
    return;
  }
  if (!draft.referenceCode.trim()) {
    draftErrorMessage.value = "请填写外部案号或内部依据编号";
    return;
  }
  submitting.value = true;
  try {
    const file = evidenceFiles.value[0]?.raw;
    if (file instanceof File) {
      const [uploaded, sha256] = await Promise.all([
        uploadProjectFundDisputeEvidenceWithCapability(file, file.name),
        sha256File(file)
      ]);
      draft.evidenceFileId = uploaded.id;
      draft.evidenceSha256 = sha256;
    }
    if (!draft.evidenceFileId || !draft.evidenceSha256) {
      throw new Error("请选择真实依据文件");
    }
    await persistProjectFundDisputeDraftWithCapability({
      ...(draft.disputeId ? { disputeId: draft.disputeId } : {}),
      ...(draft.entryId ? { entryId: draft.entryId, expectedRevision: draft.revision } : {}),
      projectId: selectedProjectId.value,
      businessCode: draft.businessCode,
      ...(affiliateAssignmentId ? { affiliateAssignmentId } : {}),
      fundHolderKind: draft.fundHolderKind,
      fundHolderId: draft.fundHolderId,
      disputeKind: draft.disputeKind,
      counterpartyKind: draft.counterpartyKind,
      counterpartyId: draft.counterpartyId,
      counterpartyNameSnapshot: draft.counterpartyNameSnapshot,
      basisKind: draft.basisKind,
      basisBusinessIdOrEvidenceSha256: draft.basisBusinessIdOrEvidenceSha256 || draft.evidenceSha256,
      referenceCode: draft.referenceCode.trim(),
      entryKind: draft.entryKind,
      ...(draft.adjustsEntryId ? { adjustsEntryId: draft.adjustsEntryId } : {}),
      amountCents: yuanTextToCentsText(draft.amountYuan.trim()),
      occurredAt: draft.occurredAt,
      evidenceFileId: draft.evidenceFileId,
      evidenceSha256: draft.evidenceSha256,
      disputeSummary: draft.disputeSummary,
      ...(draft.entryKind === "release"
        ? { resolutionBasisSummary: draft.resolutionBasisSummary }
        : {}),
      replacementImpacts: [],
      idempotencyKey: crypto.randomUUID()
    });
    draftVisible.value = false;
    await loadWorkbench();
    await toastSuccess("争议冻结资金草稿已保存，尚未进入正式账");
  } catch (error) {
    draftErrorMessage.value = formatUnknownApiError(error, "保存争议冻结资金草稿失败");
  } finally {
    submitting.value = false;
  }
}

async function submitProjectFundDisputeWithCapability(
  entry: ProjectFundDisputeEntryReadModel
) {
  const capability = await fetchProjectFundDisputeCapabilities(selectedProjectId.value);
  const operationAllowed = capability.submit;
  if (!operationAllowed) throw new Error("当前岗位不能提交争议冻结资金");
  return transitionProjectFundDispute(entry.id, {
    action: "submit",
    expectedRevision: entry.revision,
    expectedFingerprint: entry.fingerprint,
    idempotencyKey: crypto.randomUUID()
  });
}

async function attestProjectFundDisputeWithCapability(
  entry: ProjectFundDisputeEntryReadModel
) {
  const capability = await fetchProjectFundDisputeCapabilities(selectedProjectId.value);
  const operationAllowed = capability.attest;
  if (!operationAllowed) throw new Error("当前岗位不能见证争议冻结资金");
  return transitionProjectFundDispute(entry.id, {
    action: "attest",
    expectedRevision: entry.revision,
    expectedFingerprint: entry.fingerprint,
    idempotencyKey: crypto.randomUUID()
  });
}

async function confirmProjectFundDisputeWithCapability(
  entry: ProjectFundDisputeEntryReadModel
) {
  const capability = await fetchProjectFundDisputeCapabilities(selectedProjectId.value);
  const operationAllowed = capability.confirm;
  if (!operationAllowed) throw new Error("当前岗位不能确认争议冻结资金");
  return transitionProjectFundDispute(entry.id, {
    action: "confirm",
    expectedRevision: entry.revision,
    expectedFingerprint: entry.fingerprint,
    idempotencyKey: crypto.randomUUID()
  });
}

async function returnProjectFundDisputeWithCapability(
  entry: ProjectFundDisputeEntryReadModel,
  reason: string
) {
  const capability = await fetchProjectFundDisputeCapabilities(selectedProjectId.value);
  const operationAllowed = capability.return;
  if (!operationAllowed) throw new Error("当前岗位不能退回争议冻结资金");
  return transitionProjectFundDispute(entry.id, {
    action: "return",
    expectedRevision: entry.revision,
    expectedFingerprint: entry.fingerprint,
    idempotencyKey: crypto.randomUUID(),
    reason
  });
}

function openAction(
  entry: ProjectFundDisputeEntryReadModel,
  action: "submit" | "attest" | "confirm" | "return"
) {
  actionErrorMessage.value = "";
  actionEntry.value = entry;
  pendingAction.value = action;
  actionVisible.value = true;
}

async function executeAction(values: { reason: string }) {
  if (!actionEntry.value) return;
  const executedAction = pendingAction.value;
  const executedEntryId = actionEntry.value.id;
  const isReviewAction =
    executedAction === "attest" || executedAction === "confirm" || executedAction === "return";
  actionErrorMessage.value = "";
  submitting.value = true;
  try {
    if (executedAction === "submit") {
      await submitProjectFundDisputeWithCapability(actionEntry.value);
    } else if (executedAction === "attest") {
      await attestProjectFundDisputeWithCapability(actionEntry.value);
    } else if (executedAction === "confirm") {
      await confirmProjectFundDisputeWithCapability(actionEntry.value);
    } else {
      await returnProjectFundDisputeWithCapability(actionEntry.value, values.reason);
    }
    actionVisible.value = false;
    await loadWorkbench();
    await toastSuccess(`${actionTitle.value}已完成`);
    if (isReviewAction && getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: executedAction,
          businessType: "project_fund_dispute",
          businessId: executedEntryId,
          routeFullPath: route.fullPath ?? ""
        },
        { userId: auth?.user?.id }
      );
    }
  } catch (error) {
    if (isReviewAction && getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(error, {
        action: executedAction,
        businessType: "project_fund_dispute",
        businessId: executedEntryId,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        actionVisible.value = false;
        actionErrorMessage.value = "";
        return;
      }
    }
    actionErrorMessage.value = formatUnknownApiError(error, `${actionTitle.value}失败`);
  } finally {
    submitting.value = false;
  }
}

async function deleteProjectFundDisputeDraftWithCapability(row: ProjectFundDisputeEntryReadModel) {
  const capability = await fetchProjectFundDisputeCapabilities(selectedProjectId.value);
  const operationAllowed = capability.prepare;
  if (!operationAllowed) throw new Error("当前岗位没有争议冻结资金草稿删除权限");
  return deleteProjectFundDisputeDraft(row.id, row.revision);
}

async function handleDeleteDraft(row: ProjectFundDisputeEntryReadModel) {
  if (submitting.value) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    await deleteProjectFundDisputeDraftWithCapability(row);
    if (selectedEntryId.value === row.id) closeEntryDetail();
    await loadWorkbench();
    await toastSuccess("未提交草稿已删除");
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "删除争议冻结资金草稿失败");
  } finally {
    submitting.value = false;
  }
}

const disputeStatusOptions = [
  { label: "全部状态", value: "" },
  ...Object.entries(projectFundDisputeStatusLabels).map(([value, label]) => ({ value, label }))
];
const filteredRows = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return rows.value.filter((row) => {
    if (statusFilter.value && row.status !== statusFilter.value) return false;
    if (!kw) return true;
    const entryKindLabel =
      projectFundDisputeEntryKindLabels[
        row.entryKind as keyof typeof projectFundDisputeEntryKindLabels
      ] ?? "";
    const statusLabel =
      projectFundDisputeStatusLabels[
        row.status as keyof typeof projectFundDisputeStatusLabels
      ] ?? "";
    return [
      row.businessCode,
      row.counterpartyNameSnapshot ?? "",
      row.custodianCompanyName ?? "",
      row.disputeSummary ?? "",
      row.handlerName ?? "",
      entryKindLabel,
      statusLabel
    ]
      .join(" ")
      .toLowerCase()
      .includes(kw);
  });
});
const sortedFilteredRows = computed(() =>
  sortProjectFundDisputeRows(filteredRows.value, tablePrefs.sort.value)
);
const hasActiveFilters = computed(
  () => Boolean(keyword.value.trim()) || Boolean(statusFilter.value)
);
const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (statusFilter.value) {
    const label =
      disputeStatusOptions.find((option) => option.value === statusFilter.value)?.label ??
      statusFilter.value;
    chips.push({ key: "status", label: "状态", valueLabel: label });
  }
  return chips;
});
const ledgerCountText = computed(() =>
  hasActiveFilters.value
    ? `匹配 ${filteredRows.value.length} / ${rows.value.length} 笔争议冻结分录`
    : `共 ${rows.value.length} 笔争议冻结分录`
);
function resetFilters() {
  keyword.value = "";
  statusFilter.value = "";
}
function removeFilterChip(key: string) {
  if (key === "status") statusFilter.value = "";
}

async function sha256File(file: File) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
</script>

<template>
  <section class="dispute-workbench jg-responsive-ledger">
    <JgPageHeader title="争议冻结资金">
      <template #actions>
        <JgBusinessHelp
          title="办理与附件说明"
          placement="bottom-right"
          text="按项目核对现金限制及追加分录，现金限制仅影响可分配金额，不形成成本、应付或资金移动。须提供真实有效业务依据方可登记金额；合同或财务人员准备并提交、项目经理或合同部主管独立见证、财务部主管确认。"
        />
        <t-button
          v-if="capabilities.prepare"
          theme="primary"
          size="medium"
          @click="openCreate"
        >
          登记争议冻结资金
        </t-button>
      </template>
    </JgPageHeader>

    <t-alert
      v-if="errorMessage"
      theme="error"
      title="暂时无法处理"
      :message="errorMessage"
      :close="false"
    />

    <JgLedgerCard
      class="restriction-ledger-card"
      title="争议冻结资金分录"
      :count-text="ledgerCountText"
      aria-label="争议冻结资金台账"
    >
      <template #toolbar>
        <JgFilterBar
          v-model:keyword="keyword"
          filter-mode="client-all"
          embedded
          keyword-placeholder="搜索业务编号 / 争议相对方 / 说明"
          keyword-aria-label="搜索争议冻结资金分录"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-reset="true"
          :loading="loading"
          @reset="resetFilters"
          @remove-chip="removeFilterChip"
        >
          <template #primary>
            <div class="project-filter">
              <t-select
                v-model="selectedProjectId"
                :options="projectOptions"
                size="medium"
                filterable
                :loading="loading"
                :disabled="loading || submitting"
                placeholder="选择授权项目"
                aria-label="按项目筛选"
                @change="changeProject"
              />
            </div>
            <div class="status-filter">
              <t-select
                v-model="statusFilter"
                :options="disputeStatusOptions"
                size="medium"
                clearable
                placeholder="全部状态"
                aria-label="按状态筛选"
                :disabled="loading"
              />
            </div>
          </template>
        </JgFilterBar>
      </template>

      <t-empty
        v-if="!loading && sortedFilteredRows.length === 0 && hasActiveFilters"
        title="未找到匹配的争议冻结资金记录"
        description="当前筛选条件下暂无匹配记录，请调整筛选条件或重置筛选。"
      >
        <template #action>
          <t-button
            variant="outline"
            size="medium"
            @click="resetFilters"
          >
            重置筛选
          </t-button>
        </template>
      </t-empty>
      <t-empty
        v-else-if="!loading && sortedFilteredRows.length === 0"
        title="暂无争议冻结资金记录"
        :description="capabilities.prepare ? '可按项目登记争议冻结资金分录，待争议解决后再办理释放。' : '当前岗位为只读或核对视图，暂无可查阅的争议冻结资金记录。'"
      >
        <template
          v-if="capabilities.prepare"
          #action
        >
          <t-button
            theme="primary"
            size="medium"
            @click="openCreate"
          >
            登记争议冻结资金
          </t-button>
        </template>
      </t-empty>
      <div
        v-else-if="!isCompact"
        class="desktop-table"
      >
        <JgLedgerTable
          :data="sortedFilteredRows"
          :preferences="tablePrefs"
          row-key="id"
          size="small"
          scroll-mode="viewport"
          hover
          :loading="loading"
          table-width-mode="wide"
          empty="暂无争议冻结资金记录"
          @sort-change="handleTableSortChange"
          @reset-preferences="handleResetTablePreferences"
        >
          <template #businessCode="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="project_fund_dispute"
              :record-id="row.id"
              :route-context="{ projectId: selectedProjectId }"
              :label="row.businessCode"
              mono
            />
          </template>
          <template #disputeSummary="{ row }">
            <JgLedgerSummaryCell :text="row.disputeSummary" />
          </template>
          <template #entryKind="{ row }">
            {{ projectFundDisputeEntryKindLabels[row.entryKind as keyof typeof projectFundDisputeEntryKindLabels] }}
          </template>
          <template #amountCents="{ row }">
            <span class="jg-amount jg-money">{{ formatCentsDisplay(row.amountCents) }}</span>
          </template>
          <template #createdAt="{ row }">
            <span class="jg-mono-code">{{ formatBeijingDateTime(row.createdAt) }}</span>
          </template>
          <template #status="{ row }">
            <t-tag
              size="small"
              variant="light"
              :theme="statusTagTheme(row.status)"
            >
              {{ projectFundDisputeStatusLabels[row.status as keyof typeof projectFundDisputeStatusLabels] }}
            </t-tag>
          </template>
          <template #actions="{ row }">
            <CashRestrictionEntryActions
              :actions="row.actions"
              :can-append="row.status === 'confirmed' && capabilities.prepare"
              :can-delete-draft="Boolean(row.canDeleteDraft)"
              :show-view-detail="true"
              witness-label="独立见证"
              @view-detail="selectEntry(row.id)"
              @select="(action) => selectEntryAction(row, action)"
              @delete="handleDeleteDraft(row)"
            />
          </template>
        </JgLedgerTable>
      </div>
      <div
        v-else
        class="restriction-mobile-wrap"
      >
        <BusinessMobileCards
          :items="mobileCards"
          :loading="loading"
          empty-text="暂无争议冻结资金记录"
          @open="selectEntry"
        />
        <section
          v-if="selectedRow"
          ref="selectedDetail"
          class="mobile-entry-detail"
          tabindex="-1"
          aria-label="资金与证据"
        >
          <h2>资金与证据</h2>
          <t-alert
            v-if="selectedRow.status === 'returned'"
            theme="warning"
            title="该记录已被退回，请修改后重新提交"
            :message="selectedRow.returnReason || '未填写退回原因'"
            :close="false"
          />
          <p>{{ selectedRow.businessCode }} · 第 {{ selectedRow.sequenceNo }} 笔</p>
          <dl>
            <div><dt>分录金额（元）</dt><dd class="jg-money">{{ formatCentsDisplay(selectedRow.amountCents) }}</dd></div>
            <div><dt>资金当前持有主体</dt><dd>{{ holderName }}</dd></div>
            <div><dt>变化类型</dt><dd>{{ projectFundDisputeEntryKindLabels[selectedRow.entryKind] }}</dd></div>
            <div><dt>业务发生日</dt><dd>{{ selectedRow.occurredAt }}</dd></div>
            <div>
              <dt>证据</dt>
              <dd>
                <t-button
                  v-if="selectedRow.evidenceFileId"
                  size="small"
                  variant="text"
                  theme="primary"
                  :loading="evidenceDownloading"
                  @click="downloadDisputeEvidence(selectedRow)"
                >
                  下载原资料
                </t-button>
                <span v-else>无附件</span>
              </dd>
            </div>
            <div><dt>确认时间</dt><dd>{{ formatBeijingDateTime(selectedRow.confirmedAt, { seconds: true }) }}</dd></div>
          </dl>
          <CashRestrictionEntryActions
            :actions="selectedRow.actions"
            size="medium"
            :can-append="selectedRow.status === 'confirmed' && capabilities.prepare"
            :can-delete-draft="Boolean(selectedRow.canDeleteDraft)"
            witness-label="独立见证"
            @select="(action) => selectedRow && selectEntryAction(selectedRow, action)"
            @delete="selectedRow && handleDeleteDraft(selectedRow)"
          />
        </section>
      </div>
    </JgLedgerCard>

    <JgFullscreenActionPage
      v-model:visible="detailVisible"
      :title="selectedRow ? `争议冻结资金：${selectedRow.businessCode}` : '争议冻结资金详情'"
      :business-code="selectedRow?.businessCode"
      :status-label="selectedRow ? projectFundDisputeStatusLabels[selectedRow.status] : ''"
      :status-tone="selectedRow ? statusTagTheme(selectedRow.status) : 'default'"
      back-label="返回争议冻结资金台账"
      @close="closeEntryDetail"
    >
      <section
        v-if="selectedRow"
        class="jg-surface-panel restriction-detail-panel"
      >
        <t-alert
          v-if="selectedRow.status === 'returned'"
          theme="warning"
          title="该记录已被退回，请修改后重新提交"
          :message="selectedRow.returnReason || '未填写退回原因'"
          :close="false"
        />
        <dl class="restriction-detail-grid">
          <div><dt>业务编号</dt><dd class="jg-mono-code">{{ selectedRow.businessCode }} · 第 {{ selectedRow.sequenceNo }} 笔</dd></div>
          <div><dt>争议相对方</dt><dd>{{ selectedRow.counterpartyNameSnapshot || "—" }}</dd></div>
          <div><dt>变化类型</dt><dd>{{ projectFundDisputeEntryKindLabels[selectedRow.entryKind] }}</dd></div>
          <div><dt>分录金额（元）</dt><dd class="jg-money">{{ formatCentsDisplay(selectedRow.amountCents) }}</dd></div>
          <div><dt>资金当前持有主体</dt><dd>{{ holderName }}</dd></div>
          <div><dt>经办人</dt><dd>{{ selectedRow.handlerName || "—" }}</dd></div>
          <div><dt>业务发生日</dt><dd class="jg-mono-code">{{ selectedRow.occurredAt }}</dd></div>
          <div><dt>提交时间</dt><dd class="jg-mono-code">{{ formatBeijingDateTime(selectedRow.createdAt, { seconds: true }) }}</dd></div>
          <div>
            <dt>证据状态</dt>
            <dd>
              <t-button
                v-if="selectedRow.evidenceFileId"
                size="small"
                variant="text"
                theme="primary"
                :loading="evidenceDownloading"
                @click="downloadDisputeEvidence(selectedRow)"
              >
                下载原资料
              </t-button>
              <span v-else>无附件</span>
            </dd>
          </div>
          <div><dt>确认时间</dt><dd class="jg-mono-code">{{ formatBeijingDateTime(selectedRow.confirmedAt, { seconds: true }) }}</dd></div>
          <div><dt>争议说明</dt><dd>{{ selectedRow.disputeSummary || "—" }}</dd></div>
          <div v-if="selectedRow.resolutionBasisSummary"><dt>解除依据</dt><dd>{{ selectedRow.resolutionBasisSummary }}</dd></div>
        </dl>
        <div class="restriction-detail-actions">
          <CashRestrictionEntryActions
            :actions="selectedRow.actions"
            size="medium"
            :can-append="selectedRow.status === 'confirmed' && capabilities.prepare"
            :can-delete-draft="Boolean(selectedRow.canDeleteDraft)"
            witness-label="独立见证"
            @select="(action) => selectedRow && selectEntryAction(selectedRow, action)"
            @delete="selectedRow && handleDeleteDraft(selectedRow)"
          />
        </div>
      </section>
    </JgFullscreenActionPage>

    <t-dialog
      v-model:visible="draftVisible"
      attach="body"
      :header="editingEntry ? '修改争议冻结资金草稿' : '登记争议冻结资金'"
      :confirm-btn="{ loading: submitting }"
      :close-on-esc-keydown="!submitting"
      :close-on-overlay-click="false"
      destroy-on-close
      placement="center"
      width="min(800px, 94vw)"
      @confirm="saveDraft"
      @closed="() => { if (!draftVisible) resetDraft(); }"
    >
      <t-alert
        v-if="editingEntry?.status === 'returned'"
        class="draft-dialog__error"
        theme="warning"
        title="退回原因"
        :message="editingEntry.returnReason || '未填写退回原因'"
        :close="false"
      />
      <t-alert
        v-if="draftErrorMessage"
        class="draft-dialog__error"
        theme="error"
        :message="draftErrorMessage"
      />
      <t-form
        label-align="top"
        class="draft-form"
      >
        <t-form-item label="业务编号" required-mark>
          <t-input v-model="draft.businessCode" :disabled="Boolean(draft.entryId)" placeholder="例如 DJ-202612-001" />
        </t-form-item>
        <t-form-item label="争议类型" required-mark>
          <t-select
            v-model="draft.disputeKind"
            :disabled="Boolean(draft.entryId)"
            :options="disputeKindOptions"
          />
        </t-form-item>
        <t-form-item label="相对方类型" required-mark>
          <t-select
            v-model="draft.counterpartyKind"
            :disabled="Boolean(draft.entryId)"
            :options="counterpartyKindOptions"
            placeholder="请选择相对方类型"
          />
        </t-form-item>
        <t-form-item label="相对方编号或标识" required-mark>
          <t-input v-model="draft.counterpartyId" :disabled="Boolean(draft.entryId)" placeholder="合作单位编号或证件/业务标识" />
        </t-form-item>
        <t-form-item label="相对方名称" required-mark>
          <t-input v-model="draft.counterpartyNameSnapshot" placeholder="请输入对方单位或个人全称" />
        </t-form-item>
        <t-form-item label="资金当前持有主体" required-mark>
          <t-select
            :value="`${draft.fundHolderKind}:${draft.fundHolderId}`"
            :disabled="Boolean(draft.entryId)"
            :options="holderOptions"
            @change="(value: unknown) => chooseHolder(String(value))"
          />
        </t-form-item>
        <t-form-item label="本次变化" required-mark>
          <t-select
            v-model="draft.entryKind"
            :disabled="!draft.disputeId || Boolean(draft.entryId)"
            :options="[
              { value: 'establish', label: '建立争议占用' },
              { value: 'increase', label: '增加争议占用' },
              { value: 'release', label: '解除争议占用' },
              { value: 'technical_reversal', label: '技术冲销' }
            ]"
          />
        </t-form-item>
        <t-form-item
          v-if="draft.entryKind === 'release' || draft.entryKind === 'technical_reversal'"
          label="所调整的已确认争议分录"
          required-mark
        >
          <t-select
            v-model="draft.adjustsEntryId"
            :disabled="Boolean(draft.entryId)"
            :options="confirmedIncreaseOptions"
          />
        </t-form-item>
        <t-form-item label="金额（元）" required-mark>
          <JgMoneyInput
            v-model="draft.amountYuan"
            unit="yuan"
            placeholder="0.00"
          />
        </t-form-item>
        <t-form-item label="业务发生日" required-mark>
          <t-date-picker v-model="draft.occurredAt" />
        </t-form-item>
        <t-form-item label="依据类型" required-mark>
          <t-select
            v-model="draft.basisKind"
            :disabled="Boolean(draft.entryId)"
            :options="basisKindOptions"
            placeholder="请选择依据类型"
          />
        </t-form-item>
        <t-form-item label="关联业务单号（没有可留空，以所传附件为准）">
          <t-input v-model="draft.basisBusinessIdOrEvidenceSha256" :disabled="Boolean(draft.entryId)" placeholder="选填" />
        </t-form-item>
        <t-form-item label="外部案号或内部依据编号" required-mark class="draft-form__full">
          <t-input v-model="draft.referenceCode" placeholder="例如（2026）粤01民初123号 或内部依据单号" />
        </t-form-item>
        <t-form-item label="争议摘要" required-mark class="draft-form__full">
          <t-textarea v-model="draft.disputeSummary" placeholder="请简述争议事由、金额来源与当前进展" />
        </t-form-item>
        <t-form-item
          v-if="draft.entryKind === 'release'"
          label="解决依据"
          required-mark
          class="draft-form__full"
        >
          <t-textarea v-model="draft.resolutionBasisSummary" placeholder="请说明和解、撤诉或判决等解除依据" />
        </t-form-item>
        <t-form-item label="上传依据附件（合同/凭证/照片）" required-mark class="draft-form__full">
          <t-upload
            v-model="evidenceFiles"
            theme="file-flow"
            :auto-upload="false"
            :multiple="false"
            :upload-button="null"
            :cancel-upload-button="null"
            tips="依据文件将在提交登记时一并上传。"
          />
        </t-form-item>
      </t-form>
    </t-dialog>

    <SensitiveActionDialog
      v-model="actionVisible"
      :title="actionTitle"
      :description="actionDescription"
      :confirm-theme="pendingAction === 'return' ? 'danger' : 'primary'"
      :loading="submitting"
      :error="actionErrorMessage"
      :require-reason="pendingAction === 'return'"
      @confirm="executeAction"
      @cancel="actionErrorMessage = ''"
    />

    <ApprovalWithdrawDialog
      v-model:visible="withdrawVisible"
      title="撤回争议冻结资金"
      :facts="withdrawFacts"
      extra-hint="撤回后记录将落回草稿态，可修改金额、说明或依据后重新提交，或直接放弃。"
      :loading="submitting"
      :error="withdrawErrorMessage"
      confirm-text="确认撤回"
      cancel-text="暂不撤回"
      @confirm="confirmWithdrawEntry"
      @cancel="withdrawErrorMessage = ''"
    />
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

.dispute-workbench {
  display: grid;
  gap: var(--jg-space-md);
}

.draft-dialog__error {
  margin-bottom: var(--jg-space-md);
}

.draft-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  max-height: min(68vh, 620px);
  overflow-y: auto;
  padding-right: var(--jg-space-xs);
  padding-bottom: var(--jg-space-md);
}

.draft-form :deep(.t-form__item) {
  min-width: 0;
  margin-bottom: 0;
}

.draft-form :deep(.t-date-picker) {
  width: 100%;
}

.draft-form__full {
  grid-column: 1 / -1;
}

.restriction-rules-toggle {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.restriction-rules-toggle summary {
  cursor: pointer;
  user-select: none;
}

.restriction-rules-body {
  margin-top: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  display: grid;
  gap: var(--jg-space-xs);
}

.restriction-rules-body p {
  margin: 0;
}

.restriction-ledger-card :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.restriction-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.restriction-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
  flex: 1 1 auto;
  min-width: 0;
}

.project-filter {
  width: 280px;
  max-width: 100%;
}

.status-filter {
  width: 180px;
  max-width: 100%;
}

.restriction-summary {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.restriction-mobile-wrap {
  display: none;
}

.mobile-entry-detail { display: none; }
.mobile-entry-detail h2 { margin: 0; font-size: var(--jg-font-size-section-title); }
.mobile-entry-detail p { margin: 0; color: var(--jg-color-text-secondary); }
.mobile-entry-detail dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
}
.mobile-entry-detail dl > div {
  padding: var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}
.mobile-entry-detail dt { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.mobile-entry-detail dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }

.restriction-detail-panel {
  display: grid;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-lg);
}
.restriction-detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-md);
  margin: 0;
}
.restriction-detail-grid > div {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}
.restriction-detail-grid dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.restriction-detail-grid dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  overflow-wrap: anywhere;
}
.restriction-detail-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
@media (max-width: 767px) {
  .project-filter,
  .status-filter { width: 100%; }
  .desktop-table { display: none; }
  .restriction-mobile-wrap { display: block; padding: var(--jg-space-sm); }
  .mobile-entry-detail { display: grid; gap: var(--jg-space-sm); margin-top: var(--jg-space-md); }
  .mobile-entry-detail dl { grid-template-columns: minmax(0, 1fr); }
  .draft-form {
    grid-template-columns: minmax(0, 1fr);
    max-height: none;
    overflow-y: visible;
    padding-right: 0;
  }
}
</style>
