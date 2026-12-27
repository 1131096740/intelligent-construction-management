<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { toastSuccess } from "../../lib/feedback-toast";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import { useAuthStore } from "../../auth/auth.store";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import { fetchFundAccounts } from "../../api/fund-account.api";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode
} from "../../api/project-operating-profile.api";
import type {
  FundReceiptEvidenceFile,
  FundReceiptOpeningTreatment,
  FundReceiptStatus
} from "../../api/fund-account-advance.api";
import {
  fetchProjectCashReturnDetail,
  fetchProjectCashReturnOptions,
  registerProjectCashReturn,
  resubmitProjectCashReturn,
  updateProjectCashReturnDraft,
  uploadProjectCashReturnEvidence,
  type ProjectCashReturnAttributionScope,
  type ProjectCashReturnOptions,
  type ProjectCashReturnSourceKind,
  type UpdateProjectCashReturnDraftInput
} from "../../api/fund-account-cash-return.api";
import { formatUnknownApiError } from "../../api/error-message";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgSubmitResult from "../../components/JgSubmitResult.vue";
import PublicCashCustodianSetupAlert from "../../components/PublicCashCustodianSetupAlert.vue";
import { useServerFormDraft } from "../../composables/useServerFormDraft";
import { notifySaveDraftAndStartNextResult } from "../../lib/form-draft-next";
import { formatCentsDisplay } from "../../lib/money";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";
import {
  extractDraftAttachmentMeta,
  formatDraftAmountText,
  formatReceiptOpeningTreatmentLabel,
  readDraftBoolean,
  readDraftString
} from "./fund-form-draft.helpers";
import {
  useFundAccountOpeningTreatment,
  type FundAccountOpeningContext
} from "./useFundAccountOpeningTreatment";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const evidencePickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const stagedEvidenceFiles = ref<UploadFile[]>([]);
const evidencePickerScope = `fund-cash-return:${crypto.randomUUID()}`;
const runAttachmentMutation = async (task: () => Promise<void>) => { await task(); };

const editId = computed(() => (typeof route.params.id === "string" ? route.params.id : null));
const isResubmit = computed(() => Boolean(editId.value));
const editStatus = ref<FundReceiptStatus | null>(null);
const isDraftEntityEdit = computed(() => isResubmit.value && editStatus.value === "draft");
const loading = ref(true);
const loadingOptions = ref(false);
const submitting = ref(false);
const savingEntityDraft = ref(false);
const uploading = ref(false);
const loadError = ref("");
const submitError = ref("");

const editRevision = ref(1);
const editCode = ref("");
const returnReasonBanner = ref("");
const projects = ref<Array<{ id: string; name: string }>>([]);
const options = ref<ProjectCashReturnOptions | null>(null);
const isSelfOperatedProject = ref(false);
const evidenceFile = ref<FundReceiptEvidenceFile | null>(null);
const draftRecheckWarnings = ref<string[]>([]);
const applyingDraftState = ref(false);
const submittedResult = ref<{
  code: string;
  statusLabel: string;
  statusTone: "success" | "primary";
  title: string;
  subtitle: string;
  amountText: string;
  scopeLabel: string;
  counterpartyName: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);

const form = reactive({
  attributionScope: "project" as ProjectCashReturnAttributionScope,
  projectId: "",
  sourceKind: "inside_contract" as ProjectCashReturnSourceKind,
  contractId: "",
  outsideSelectionKey: "",
  linkedCompanyEntityId: "",
  counterpartyName: "",
  grossReturnedAmountYuan: "",
  netCashReceivedYuan: "",
  handlingFeeYuan: "0",
  receivedOn: chinaDateOnly(),
  openingTreatment: "post_opening_add" as FundReceiptOpeningTreatment,
  reduceOriginalCost: true,
  evidenceReference: "",
  note: "",
  confirmationPassword: "",
  idempotencyKey: crypto.randomUUID()
});

const initialFormSnapshot = ref("");
function serializeFormSnapshot(): string {
  return JSON.stringify({
    attributionScope: form.attributionScope,
    projectId: form.projectId,
    sourceKind: form.sourceKind,
    contractId: form.contractId,
    outsideSelectionKey: form.outsideSelectionKey,
    linkedCompanyEntityId: form.linkedCompanyEntityId,
    counterpartyName: form.counterpartyName,
    grossReturnedAmountYuan: form.grossReturnedAmountYuan,
    netCashReceivedYuan: form.netCashReceivedYuan,
    handlingFeeYuan: form.handlingFeeYuan,
    receivedOn: form.receivedOn,
    openingTreatment: form.openingTreatment,
    reduceOriginalCost: form.reduceOriginalCost,
    evidenceReference: form.evidenceReference,
    note: form.note,
    evidenceFileId: evidenceFile.value?.id ?? null
  });
}
const hasUnsavedChanges = computed(
  () =>
    isResubmit.value &&
    !loading.value &&
    Boolean(initialFormSnapshot.value) &&
    serializeFormSnapshot() !== initialFormSnapshot.value
);
const unsavedGuard = useUnsavedChangesGuard({ isDirty: hasUnsavedChanges });

const sourceKindOptions = computed(() => {
  const base = [
    { label: "表内合同", value: "inside_contract" },
    { label: "表外合同", value: "outside_contract" },
    { label: "其他", value: "other" }
  ];
  return isSelfOperatedProject.value
    ? base.filter(item => item.value !== "outside_contract")
    : base;
});

const projectOptions = computed(() =>
  projects.value.map(project => ({ label: project.name, value: project.id }))
);

const publicCashContext = computed<FundAccountOpeningContext | null>(() => {
  const pub = options.value?.publicCash;
  if (!pub?.currentRegistrationId) return null;
  return {
    asOfDate: pub.asOfDate,
    balanceYuan: pub.balanceYuan,
    pendingReview: pub.pendingReview,
    allowedOpeningTreatments: pub.allowedOpeningTreatments,
    canRegisterPostOpening: pub.canRegisterPostOpening,
    canRegisterHistorical: pub.canRegisterHistorical,
    directConfirmForHistorical: pub.directConfirmForHistorical,
    requiresPasswordForHistorical: pub.requiresPasswordForHistorical
  };
});

const receivedOnRef = computed({
  get: () => form.receivedOn,
  set: (value: string) => {
    form.receivedOn = value;
  }
});

const openingTreatmentRef = computed({
  get: () => form.openingTreatment,
  set: (value: FundReceiptOpeningTreatment) => {
    form.openingTreatment = value;
  }
});

const openingPolicy = useFundAccountOpeningTreatment({
  account: publicCashContext,
  receivedOn: receivedOnRef,
  openingTreatment: openingTreatmentRef,
  isResubmit,
  receiptLabel: "项目现金回流"
});

const insideContractChoices = computed(() =>
  (options.value?.insideContracts ?? []).map(contract => ({
    label: [
      contract.code,
      contract.name,
      contract.counterparty,
      contract.unsettledHistoricalAdvanceWarning ? "（仅预付未结算）" : ""
    ].filter(Boolean).join(" · "),
    value: contract.id
  }))
);

function outsideOptionKey(item: {
  linkType?: "affiliate_fact" | "affiliate_contract";
  affiliateContractFactId?: string | null;
  contractId?: string | null;
  id: string;
}): string {
  if (item.linkType === "affiliate_contract" || item.contractId) {
    return `contract:${item.contractId ?? item.id}`;
  }
  return `fact:${item.affiliateContractFactId ?? item.id}`;
}

const outsideContractChoices = computed(() =>
  (options.value?.outsideContracts ?? []).map(contract => ({
    label: [
      contract.code,
      contract.name && contract.name !== contract.code ? contract.name : "",
      contract.counterpartyName,
      contract.affiliateName,
      contract.unsettledHistoricalAdvanceWarning ? "（仅预付未结算）" : ""
    ].filter(Boolean).join(" · "),
    value: outsideOptionKey(contract)
  }))
);

const companyChoices = computed(() =>
  (options.value?.companies ?? []).map(company => ({
    label: company.name,
    value: company.id
  }))
);

const selectedInsideContract = computed(() =>
  form.sourceKind === "inside_contract"
    ? (options.value?.insideContracts.find(item => item.id === form.contractId) ?? null)
    : null
);

const selectedOutsideContract = computed(() =>
  form.sourceKind === "outside_contract"
    ? (options.value?.outsideContracts.find(item => outsideOptionKey(item) === form.outsideSelectionKey) ?? null)
    : null
);

const showUnsettledHistoricalWarning = computed(() =>
  Boolean(
    selectedInsideContract.value?.unsettledHistoricalAdvanceWarning ||
    selectedOutsideContract.value?.unsettledHistoricalAdvanceWarning
  )
);

function parseCentsOrNull(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+(?:\.\d{1,2})?$/u.test(trimmed)) return null;
  const [intPart, fracPart = ""] = trimmed.split(".");
  return BigInt(intPart) * 100n + BigInt(fracPart.padEnd(2, "0"));
}

function centsToInput(cents: bigint): string {
  const whole = cents / 100n;
  const frac = (cents % 100n).toString().padStart(2, "0");
  return frac === "00" ? whole.toString() : `${whole}.${frac}`;
}

function formatCents(cents: bigint): string {
  return formatCentsDisplay(cents);
}

function handleGrossAmountUpdate(val: string) {
  form.grossReturnedAmountYuan = val;
  syncFromGross();
}

function handleNetAmountUpdate(val: string) {
  form.netCashReceivedYuan = val;
  syncFromNet();
}

function handleFeeAmountUpdate(val: string) {
  form.handlingFeeYuan = val;
  syncFromFee();
}

function syncFromGross() {
  const gross = parseCentsOrNull(form.grossReturnedAmountYuan);
  const fee = parseCentsOrNull(form.handlingFeeYuan);
  if (gross !== null && fee !== null && gross > fee) {
    form.netCashReceivedYuan = centsToInput(gross - fee);
  }
}

function syncFromNet() {
  const gross = parseCentsOrNull(form.grossReturnedAmountYuan);
  const net = parseCentsOrNull(form.netCashReceivedYuan);
  if (gross !== null && net !== null && gross >= net) {
    form.handlingFeeYuan = centsToInput(gross - net);
  }
}

function syncFromFee() {
  const gross = parseCentsOrNull(form.grossReturnedAmountYuan);
  const fee = parseCentsOrNull(form.handlingFeeYuan);
  if (gross !== null && fee !== null && gross > fee) {
    form.netCashReceivedYuan = centsToInput(gross - fee);
  }
}

const previewSummary = computed(() => {
  const gross = parseCentsOrNull(form.grossReturnedAmountYuan);
  const net = parseCentsOrNull(form.netCashReceivedYuan);
  const fee = parseCentsOrNull(form.handlingFeeYuan);
  if (gross === null || net === null || fee === null) return null;
  return {
    balanced: gross === net + fee && gross > 0n && net > 0n,
    grossText: formatCents(gross),
    netText: formatCents(net),
    feeText: formatCents(fee)
  };
});

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (form.attributionScope === "project" && !form.projectId) items.push("所属项目");
  if (!form.receivedOn) items.push("实际到账日期");
  if (!form.grossReturnedAmountYuan.trim()) items.push("回流对应金额（元）");
  if (!form.netCashReceivedYuan.trim()) items.push("实收现金金额（元）");
  if (!form.evidenceReference.trim()) items.push("实际到账核对文字依据");
  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    items.push("本人当前密码二次确认");
  }
  return items;
});

const actionBarAmountText = computed(() =>
  form.netCashReceivedYuan.trim() ? formatLedgerMoney(form.netCashReceivedYuan.trim()) : undefined
);

const primaryActionLabel = computed(() =>
  isDraftEntityEdit.value
    ? "重新提交"
    : isResubmit.value
      ? "保存并重新提交复核"
      : openingPolicy.willDirectConfirm.value
        ? "确认登记并生效"
        : "提交财务主管复核"
);

function handleActionBarSaveDraft() {
  if (isDraftEntityEdit.value) {
    void saveEntityDraft();
    return;
  }
  void handleManualSaveDraft();
}

async function handleCreateAnother() {
  submittedResult.value = null;
  unsavedGuard.resetSubmitted();
  await resetFormForNextEntry();
  formDraft.resetDraftState?.();
}


const draftEnabled = computed(() => !isResubmit.value);
const formDraft = useServerFormDraft({
  formKey: "fund_cash_return",
  schemaVersion: 1,
  enabled: draftEnabled,
  autoRestoreFromRoute: false,
  isSubmitting: submitting,
  getSnapshot: () => {
    const projectName = projects.value.find(p => p.id === form.projectId)?.name ?? "";
    const counterparty = form.counterpartyName.trim();
    const titleBase = projectName ? `${projectName} · 项目现金回流` : "项目现金回流";
    return {
      title: counterparty ? `${titleBase}（${counterparty}）` : titleBase,
      amountText:
        formatDraftAmountText(form.netCashReceivedYuan) ??
        formatDraftAmountText(form.grossReturnedAmountYuan),
      projectId: form.projectId || null,
      scopeKey: "public_cash",
      payload: {
        projectId: form.projectId,
        sourceKind: form.sourceKind,
        contractId: form.contractId,
        outsideSelectionKey: form.outsideSelectionKey,
        linkedCompanyEntityId: form.linkedCompanyEntityId,
        counterpartyName: form.counterpartyName,
        grossReturnedAmountYuan: form.grossReturnedAmountYuan,
        netCashReceivedYuan: form.netCashReceivedYuan,
        handlingFeeYuan: form.handlingFeeYuan,
        receivedOn: form.receivedOn,
        openingTreatment: form.openingTreatment,
        reduceOriginalCost: form.reduceOriginalCost,
        evidenceReference: form.evidenceReference,
        note: form.note,
        savedOpeningTreatment: form.openingTreatment,
        savedAnchorAsOfDate: options.value?.publicCash.asOfDate ?? null
      },
      attachments: evidenceFile.value
        ? [{ slotKey: "evidence", fileId: evidenceFile.value.id }]
        : []
    };
  },
  applyDraft: async (draft) => {
    const data = draft.payload ?? {};
    const warnings: string[] = [];
    applyingDraftState.value = true;
    try {
      const savedProjectId = readDraftString(data, "projectId");
      if (savedProjectId) {
        if (projects.value.some(p => p.id === savedProjectId)) {
          form.projectId = savedProjectId;
          await loadProjectOptions(savedProjectId, true);
        } else {
          form.projectId = "";
          options.value = null;
          warnings.push("原草稿所选项目已不在当前可选列表或已失效，请重新选择所属项目");
        }
      } else {
        form.projectId = "";
        options.value = null;
      }

      const rawSourceKind = readDraftString(data, "sourceKind", "inside_contract");
      const normalizedSourceKind = (["inside_contract", "outside_contract", "other"].includes(rawSourceKind)
        ? rawSourceKind
        : "inside_contract") as ProjectCashReturnSourceKind;
      if (isSelfOperatedProject.value && normalizedSourceKind === "outside_contract") {
        form.sourceKind = "inside_contract";
        warnings.push("当前项目为自营总包项目，无表外合同，已自动切换为表内合同");
      } else {
        form.sourceKind = normalizedSourceKind;
      }

      const savedContractId = readDraftString(data, "contractId");
      const savedOutsideKey = readDraftString(data, "outsideSelectionKey");
      const savedCompanyId = readDraftString(data, "linkedCompanyEntityId");
      form.contractId = "";
      form.outsideSelectionKey = "";
      form.linkedCompanyEntityId = "";

      if (form.sourceKind === "inside_contract") {
        if (savedContractId) {
          if (options.value?.insideContracts.some(item => item.id === savedContractId)) {
            form.contractId = savedContractId;
          } else {
            warnings.push("原草稿关联的表内合同已失效或不在当前可选列表，请重新核对合同关联");
          }
        }
        if (savedCompanyId) {
          if (options.value?.companies.some(item => item.id === savedCompanyId)) {
            form.linkedCompanyEntityId = savedCompanyId;
          } else {
            warnings.push("原草稿关联的我方主体公司已不在可选列表，请重新确认");
          }
        }
      } else if (form.sourceKind === "outside_contract" && savedOutsideKey) {
        if (options.value?.outsideContracts.some(item => outsideOptionKey(item) === savedOutsideKey)) {
          form.outsideSelectionKey = savedOutsideKey;
        } else {
          warnings.push("原草稿关联的表外合同已失效或不在当前可选列表，请重新核对合同关联");
        }
      }

      form.counterpartyName = readDraftString(data, "counterpartyName");
      form.grossReturnedAmountYuan = readDraftString(data, "grossReturnedAmountYuan");
      form.netCashReceivedYuan = readDraftString(data, "netCashReceivedYuan");
      form.handlingFeeYuan = readDraftString(data, "handlingFeeYuan", "0");
      form.receivedOn = readDraftString(data, "receivedOn", chinaDateOnly());
      form.reduceOriginalCost = readDraftBoolean(data, "reduceOriginalCost", true);
      form.evidenceReference = readDraftString(data, "evidenceReference");
      form.note = readDraftString(data, "note");
      form.confirmationPassword = "";
      evidenceFile.value = extractDraftAttachmentMeta(draft.attachments, "evidence");

      const savedTreatment = readDraftString(
        data,
        "savedOpeningTreatment",
        readDraftString(data, "openingTreatment", "post_opening_add")
      );
      if (savedTreatment === "included_in_opening" || savedTreatment === "post_opening_add") {
        form.openingTreatment = savedTreatment;
      }

      await nextTick();

      const currentAsOfDate = options.value?.publicCash.asOfDate ?? null;
      const savedAnchorAsOfDate = readDraftString(data, "savedAnchorAsOfDate");
      if (
        (savedTreatment === "included_in_opening" || savedTreatment === "post_opening_add") &&
        form.openingTreatment !== savedTreatment
      ) {
        warnings.push(
          `原草稿保存时的余额口径为「${formatReceiptOpeningTreatmentLabel(savedTreatment)}」，因公共现金最近余额核对日（${currentAsOfDate ?? "尚未核对"}）推进或权限变化，已自动切换为「${formatReceiptOpeningTreatmentLabel(form.openingTreatment)}」，请核对后再提交`
        );
      } else if (savedAnchorAsOfDate && currentAsOfDate && savedAnchorAsOfDate !== currentAsOfDate) {
        warnings.push(
          `公共现金最近余额核对日已由 ${savedAnchorAsOfDate} 更新为 ${currentAsOfDate}，请复核到账日期与余额口径`
        );
      }
      if (openingPolicy.datePolicyError.value) {
        warnings.push(`当前草稿日期或口径存在限制：${openingPolicy.datePolicyError.value}`);
      }
      draftRecheckWarnings.value = warnings;
    } finally {
      applyingDraftState.value = false;
    }
  }
});

async function handleManualSaveDraft() {
  const saved = await formDraft.saveDraft();
  if (saved) {
    toastSuccess("草稿已保存");
  }
}

async function resetFormForNextEntry() {
  const isCompanyPool = form.attributionScope === "company_pool";
  applyingDraftState.value = true;
  try {
    form.projectId = "";
    form.sourceKind = isCompanyPool ? "other" : "inside_contract";
    form.contractId = "";
    form.outsideSelectionKey = "";
    form.linkedCompanyEntityId = "";
    form.counterpartyName = "";
    form.grossReturnedAmountYuan = "";
    form.netCashReceivedYuan = "";
    form.handlingFeeYuan = "0";
    form.receivedOn = chinaDateOnly();
    form.openingTreatment = "post_opening_add";
    form.reduceOriginalCost = !isCompanyPool;
    form.evidenceReference = "";
    form.note = "";
    form.confirmationPassword = "";
    form.idempotencyKey = crypto.randomUUID();
    options.value = null;
    isSelfOperatedProject.value = false;
    evidenceFile.value = null;
    stagedEvidenceFiles.value = [];
    draftRecheckWarnings.value = [];
    submitError.value = "";
    if (isCompanyPool) {
      await loadProjectOptions("", false);
    }
    await nextTick();
  } finally {
    applyingDraftState.value = false;
  }
}

async function handleSaveDraftAndStartNext() {
  if (submitting.value || uploading.value || formDraft.status.value === "conflict") return;
  const result = await formDraft.saveDraftAndStartNext(resetFormForNextEntry);
  notifySaveDraftAndStartNextResult(result, {
    errorMessage: formDraft.errorMessage.value
  });
}

async function loadProjectOptions(projectId: string, preserveLinkedFields = false) {
  if (!projectId && form.attributionScope !== "company_pool") {
    options.value = null;
    isSelfOperatedProject.value = false;
    return;
  }
  loadingOptions.value = true;
  submitError.value = "";
  try {
    const [nextOptions, operatingProfile] = await Promise.all([
      fetchProjectCashReturnOptions(projectId || undefined),
      projectId ? fetchProjectOperatingProfile(projectId).catch(() => null) : Promise.resolve(null)
    ]);
    options.value = nextOptions;
    isSelfOperatedProject.value =
      resolveProjectContractingMode(operatingProfile) === "self_operated";
    if (isSelfOperatedProject.value && form.sourceKind === "outside_contract") {
      form.sourceKind = "inside_contract";
      form.outsideSelectionKey = "";
    }
    if (!preserveLinkedFields) {
      form.contractId = "";
      form.outsideSelectionKey = "";
      form.linkedCompanyEntityId = "";
      form.counterpartyName = "";
    }
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "项目现金回流选项读取失败");
  } finally {
    loadingOptions.value = false;
  }
}

function onSourceKindChange() {
  form.contractId = "";
  form.outsideSelectionKey = "";
  form.linkedCompanyEntityId = "";
  form.counterpartyName = "";
}

function onInsideContractChange(contractId: string) {
  const found = options.value?.insideContracts.find(item => item.id === contractId);
  if (found) {
    form.linkedCompanyEntityId = found.companyEntityId ?? "";
    form.counterpartyName = found.counterparty;
  }
}

function onOutsideContractChange(selectionKey: string) {
  const found = options.value?.outsideContracts.find(item => outsideOptionKey(item) === selectionKey);
  if (found) {
    form.counterpartyName = found.counterpartyName;
  }
}

async function uploadCashReturnEvidenceWithCapability(projectId: string | undefined, file: File, idempotencyKey: string) {
  const capability = await fetchProjectCashReturnOptions(projectId);
  const operationAllowed = capability.canRegister;
  if (!operationAllowed) throw new Error("当前岗位无权上传现金回流凭证");
  return uploadProjectCashReturnEvidence(file, idempotencyKey);
}

async function registerCashReturnWithCapability(
  payload: Parameters<typeof registerProjectCashReturn>[0]
) {
  const capability = await fetchProjectCashReturnOptions(payload.projectId);
  const operationAllowed = capability.canRegister;
  if (!operationAllowed) throw new Error("当前岗位无权登记项目现金回流");
  return registerProjectCashReturn(payload);
}

async function resubmitCashReturnWithCapability(
  id: string,
  payload: Parameters<typeof resubmitProjectCashReturn>[1]
) {
  const capability = await fetchProjectCashReturnDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitProjectCashReturn(id, payload);
}

async function updateCashReturnDraftWithCapability(
  id: string,
  payload: UpdateProjectCashReturnDraftInput
) {
  const capability = await fetchProjectCashReturnDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许保存草稿修改");
  return updateProjectCashReturnDraft(id, payload);
}

function buildValidatedCashReturnBody(): {
  isCompanyPool: boolean;
  gross: bigint;
  net: bigint;
  fee: bigint;
  contractId: string | null;
  affiliateContractFactId: string | null;
} | null {
  const isCompanyPool = form.attributionScope === "company_pool";
  if (!isCompanyPool && !form.projectId) {
    submitError.value = "请选择所属项目";
    return null;
  }
  if (!options.value?.publicCash.currentRegistrationId) {
    submitError.value = "公共现金账户尚未完成期初核对登记，暂不可办理现金回流";
    return null;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return null;
  }
  const gross = parseCentsOrNull(form.grossReturnedAmountYuan);
  const net = parseCentsOrNull(form.netCashReceivedYuan);
  const fee = parseCentsOrNull(form.handlingFeeYuan);
  if (gross === null || net === null || fee === null || gross <= 0n || net <= 0n) {
    submitError.value = "请填写正数的回流对应金额、实收现金金额以及非负手续费（最多两位小数）";
    return null;
  }
  if (gross !== net + fee) {
    submitError.value = "金额不平衡：回流对应金额必须等于实收现金金额加上手续费";
    return null;
  }
  if (!form.receivedOn) {
    submitError.value = "请选择实际到账日期";
    return null;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写实际到账核对文字依据";
    return null;
  }
  let contractId: string | null = null;
  let affiliateContractFactId: string | null = null;
  if (!isCompanyPool) {
    if (form.sourceKind === "inside_contract") {
      contractId = form.contractId || null;
    } else if (form.sourceKind === "outside_contract" && selectedOutsideContract.value) {
      if (selectedOutsideContract.value.linkType === "affiliate_contract" || selectedOutsideContract.value.contractId) {
        contractId = selectedOutsideContract.value.contractId ?? selectedOutsideContract.value.id;
      } else {
        affiliateContractFactId = selectedOutsideContract.value.affiliateContractFactId ?? selectedOutsideContract.value.id;
      }
    }
  }
  return { isCompanyPool, gross, net, fee, contractId, affiliateContractFactId };
}

async function saveEntityDraft() {
  if (!isDraftEntityEdit.value || !editId.value || submitting.value || savingEntityDraft.value) return;
  submitError.value = "";
  const validated = buildValidatedCashReturnBody();
  if (!validated) return;
  const { isCompanyPool, gross, net, fee, contractId, affiliateContractFactId } = validated;
  savingEntityDraft.value = true;
  try {
    const updated = await updateCashReturnDraftWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      openingTreatment: "included_in_opening",
      attributionScope: form.attributionScope,
      projectId: isCompanyPool ? null : form.projectId,
      sourceKind: isCompanyPool ? "other" : form.sourceKind,
      contractId,
      affiliateContractFactId,
      linkedCompanyEntityId: !isCompanyPool && form.sourceKind === "inside_contract" ? (form.linkedCompanyEntityId || null) : null,
      counterpartyName: form.counterpartyName.trim() || null,
      grossReturnedAmountYuan: centsToInput(gross),
      netCashReceivedYuan: centsToInput(net),
      handlingFeeYuan: centsToInput(fee),
      receivedOn: form.receivedOn,
      reduceOriginalCost: isCompanyPool ? false : form.reduceOriginalCost,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null
    });
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    initialFormSnapshot.value = serializeFormSnapshot();
    broadcastWorkItemsMutated(auth.user?.id, `/project-cash-returns/${updated.id}/draft`);
    toastSuccess("草稿已保存");
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "保存草稿失败，请核对后重试");
  } finally {
    savingEntityDraft.value = false;
  }
}

async function onEvidenceFilesChange(files: UploadFile[]) {
  stagedEvidenceFiles.value = files;
  const latest = files[files.length - 1];
  const raw = latest?.raw as (File & { uploadRequestKey?: string }) | undefined;
  if (!(raw instanceof File)) return;
  const requestKey = raw.uploadRequestKey;
  if (form.attributionScope === "project" && !form.projectId) {
    submitError.value = "请先选择所属项目后再上传凭证附件";
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    return;
  }
  uploading.value = true;
  submitError.value = "";
  try {
    evidenceFile.value = await uploadCashReturnEvidenceWithCapability(
      form.attributionScope === "project" ? form.projectId : undefined,
      raw,
      crypto.randomUUID()
    );
    toastSuccess(`已上传凭证：${evidenceFile.value.originalName}`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "凭证上传失败，请重新选择");
  } finally {
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    uploading.value = false;
  }
}

function clearEvidenceFile() {
  evidenceFile.value = null;
}

async function submit() {
  submitError.value = "";
  const validated = buildValidatedCashReturnBody();
  if (!validated || !options.value?.publicCash.currentRegistrationId) return;
  const { isCompanyPool, gross, net, fee, contractId, affiliateContractFactId } = validated;
  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    submitError.value = "该笔历史补录将一步生效，请输入本人当前密码二次确认";
    return;
  }

  submitting.value = true;
  try {
    if (isResubmit.value && editId.value) {
      const updated = await resubmitCashReturnWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        openingTreatment: "included_in_opening",
        attributionScope: form.attributionScope,
        projectId: isCompanyPool ? null : form.projectId,
        sourceKind: isCompanyPool ? "other" : form.sourceKind,
        contractId,
        affiliateContractFactId,
        linkedCompanyEntityId: !isCompanyPool && form.sourceKind === "inside_contract" ? (form.linkedCompanyEntityId || null) : null,
        counterpartyName: form.counterpartyName.trim() || null,
        grossReturnedAmountYuan: centsToInput(gross),
        netCashReceivedYuan: centsToInput(net),
        handlingFeeYuan: centsToInput(fee),
        receivedOn: form.receivedOn,
        reduceOriginalCost: isCompanyPool ? false : form.reduceOriginalCost,
        evidenceReference: form.evidenceReference.trim(),
        evidenceFileId: evidenceFile.value?.id ?? null,
        note: form.note.trim() || null
      });
      unsavedGuard.markSubmitted();
      broadcastWorkItemsMutated(auth.user?.id, `/project-cash-returns/${updated.id}/resubmit`);
      toastSuccess("已修改并重新提交财务主管复核");
      const scopeLabel = isCompanyPool
        ? "多项目混池（公司统筹）"
        : (projects.value.find(p => p.id === form.projectId)?.name ?? "");
      submittedResult.value = {
        code: updated.code,
        statusLabel: "待财务复核",
        statusTone: "primary",
        title: "项目现金回流已重新提交复核",
        subtitle: `回流对应 ${formatCents(gross)}，实收现金 ${formatCents(net)}，手续费 ${formatCents(fee)}；已提交财务主管复核。`,
        amountText: formatCents(net),
        scopeLabel,
        counterpartyName: form.counterpartyName.trim(),
        approvalRoute: ["修改重提", "财务主管复核确认"],
        smsTimingHint: "本单据已进入待财务主管复核队列，财务主管可在资金账户台账办理复核；可点击下方「查看单据详情」查阅。",
        detailPath: `/资金账户/项目现金回流/${encodeURIComponent(updated.id)}`
      };
      return;
    }

    const receipt = await registerCashReturnWithCapability({
      expectedRegistrationId:
        form.openingTreatment === "post_opening_add"
          ? options.value.publicCash.currentRegistrationId
          : null,
      openingTreatment: form.openingTreatment,
      idempotencyKey: form.idempotencyKey,
      attributionScope: form.attributionScope,
      projectId: isCompanyPool ? null : form.projectId,
      sourceKind: isCompanyPool ? "other" : form.sourceKind,
      contractId,
      affiliateContractFactId,
      linkedCompanyEntityId: !isCompanyPool && form.sourceKind === "inside_contract" ? (form.linkedCompanyEntityId || null) : null,
      counterpartyName: form.counterpartyName.trim() || null,
      grossReturnedAmountYuan: centsToInput(gross),
      netCashReceivedYuan: centsToInput(net),
      handlingFeeYuan: centsToInput(fee),
      receivedOn: form.receivedOn,
      reduceOriginalCost: isCompanyPool ? false : form.reduceOriginalCost,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null,
      ...(openingPolicy.requiresPasswordForCreate.value
        ? { confirmationPassword: form.confirmationPassword }
        : {})
    });
    form.confirmationPassword = "";
    await formDraft.consumeDraft();
    unsavedGuard.markSubmitted();
    const isPending = receipt.status === "pending_review";
    const scopeLabel = isCompanyPool
      ? "多项目混池（公司统筹）"
      : (projects.value.find(p => p.id === form.projectId)?.name ?? "");
    toastSuccess(
      isPending
        ? "已提交财务主管复核（不动余额）"
        : form.openingTreatment === "included_in_opening"
          ? "历史项目现金回流已直接生效（不动余额）"
          : "项目现金回流已生效，公共现金余额已增加"
    );
    submittedResult.value = {
      code: receipt.code,
      statusLabel: isPending ? "待财务复核" : "已生效",
      statusTone: isPending ? "primary" : "success",
      title: isPending ? "项目现金回流已提交复核" : "项目现金回流已登记生效",
      subtitle: isPending
        ? `回流对应 ${formatCents(gross)}，实收现金 ${formatCents(net)}，手续费 ${formatCents(fee)}；已提交财务主管复核（不动余额）。`
        : form.openingTreatment === "included_in_opening"
          ? `回流对应 ${formatCents(gross)}，实收现金 ${formatCents(net)}，手续费 ${formatCents(fee)}；历史回流已直接生效（不动当前余额）。`
          : `回流对应 ${formatCents(gross)}，实收现金 ${formatCents(net)}，手续费 ${formatCents(fee)}；公共现金余额已实时增加。`,
      amountText: formatCents(net),
      scopeLabel,
      counterpartyName: form.counterpartyName.trim(),
      approvalRoute: isPending ? ["制单提交", "财务主管复核确认"] : [],
      smsTimingHint: isPending
        ? "本单据已进入待财务主管复核队列，财务主管可在资金账户台账办理复核；可点击下方「查看单据详情」跟进进度。"
        : "本单据已直接生效入账，无需等待审批短信通知；可点击下方「查看单据详情」查阅归档凭证。",
      detailPath: `/资金账户/项目现金回流/${encodeURIComponent(receipt.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "项目现金回流提交失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}

async function initPage() {
  loading.value = true;
  loadError.value = "";
  try {
    const accountsModel = await fetchFundAccounts();
    projects.value = accountsModel.projects;
    if (editId.value) {
      const detail = await fetchProjectCashReturnDetail(editId.value);
      editStatus.value = detail.status;
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      returnReasonBanner.value = detail.returnReason ?? "";
      form.attributionScope = detail.attributionScope ?? (detail.project ? "project" : "company_pool");
      form.projectId = detail.project?.id ?? "";
      await loadProjectOptions(detail.project?.id ?? "", true);
      form.sourceKind = detail.sourceKind;
      form.contractId = detail.sourceKind === "inside_contract" ? (detail.contractId ?? "") : "";
      if (detail.sourceKind === "outside_contract") {
        if (detail.contractId) form.outsideSelectionKey = `contract:${detail.contractId}`;
        else if (detail.affiliateContractFactId) form.outsideSelectionKey = `fact:${detail.affiliateContractFactId}`;
      }
      form.linkedCompanyEntityId = detail.linkedCompanyEntityId ?? "";
      form.counterpartyName = detail.counterpartyName ?? "";
      form.grossReturnedAmountYuan = detail.grossReturnedAmountYuan;
      form.netCashReceivedYuan = detail.netCashReceivedYuan;
      form.handlingFeeYuan = detail.handlingFeeAmountYuan;
      form.receivedOn = detail.receivedOn;
      form.openingTreatment = "included_in_opening";
      form.reduceOriginalCost = detail.reduceOriginalCost;
      form.evidenceReference = detail.evidenceReference;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
    } else {
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        const queryProjectId = typeof route.query.projectId === "string" ? route.query.projectId : "";
        const initialProjectId = projects.value.some(p => p.id === queryProjectId)
          ? queryProjectId
          : (projects.value.length === 1 ? projects.value[0]!.id : "");
        if (initialProjectId) {
          form.projectId = initialProjectId;
          await loadProjectOptions(initialProjectId, false);
        }
        formDraft.markBaseline();
      }
    }
    initialFormSnapshot.value = serializeFormSnapshot();
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "页面初始化失败，请刷新重试");
  } finally {
    loading.value = false;
  }
}

watch(
  () => form.attributionScope,
  (nextScope) => {
    if (loading.value || applyingDraftState.value) return;
    if (nextScope === "company_pool") {
      form.projectId = "";
      form.sourceKind = "other";
      form.contractId = "";
      form.outsideSelectionKey = "";
      form.linkedCompanyEntityId = "";
      form.reduceOriginalCost = false;
      void loadProjectOptions("", false);
    } else if (form.sourceKind === "other") {
      form.sourceKind = "inside_contract";
      form.reduceOriginalCost = true;
    }
  }
);

watch(
  () => form.projectId,
  (nextProjectId, prevProjectId) => {
    if (loading.value || applyingDraftState.value || nextProjectId === prevProjectId) return;
    if (form.attributionScope === "company_pool") return;
    void loadProjectOptions(nextProjectId, false);
  }
);

watch(
  () => readSingleRouteQuery(route.query, "draftId"),
  (queryDraftId) => {
    if (loading.value || isResubmit.value || !queryDraftId) return;
    if (queryDraftId === formDraft.draftId.value) return;
    void formDraft.restoreFromDraftId(queryDraftId);
  }
);

onMounted(initPage);
</script>

<template>
  <JgActionPageShell
    :title="isDraftEntityEdit ? '编辑项目现金回流草稿' : isResubmit ? '修改并重新提交项目现金回流' : '登记项目现金回流'"
    subtitle="用于记录下游或表外合同款项回流至公共现金。系统以公共现金最近余额核对日自动锁定口径，防止历史回流重复增加当前余额。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? submittedResult.statusLabel : ''"
    :status-tone="submittedResult ? submittedResult.statusTone : 'default'"
    back-to="/资金账户?tab=cash-returns"
    back-label="返回项目现金回流列表"
    :busy="submitting || savingEntityDraft"
    :sticky-footer="!submittedResult && !loading && !loadError"
  >
    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-text="submittedResult.amountText"
      amount-label="实收现金金额"
      business-type-label="项目现金回流"
      :scope-label="submittedResult.scopeLabel"
      payer-label="退回方 / 对方单位"
      :payer-name="submittedResult.counterpartyName"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续登记"
      :show-create-another="!isResubmit"
      secondary-action-label="返回项目现金回流列表"
      secondary-action-to="/资金账户?tab=cash-returns"
      @create-another="handleCreateAnother"
    />

    <template v-else>
    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    />
    <t-alert
      v-if="isDraftEntityEdit"
      theme="info"
      title="当前单据为草稿状态"
      message="您可随时点击「保存草稿」暂存本次修改，或完善后点击「重新提交」送财务主管复核。"
    />
    <t-alert
      v-if="isResubmit && !isDraftEntityEdit && returnReasonBanner"
      theme="warning"
      :title="`财务主管退回原因：${returnReasonBanner}`"
      message="退回单仅支持按「已含当前核对余额（不动余额）」修改重提；若实为核对日后到账，请返回详情页先点「作废放弃」再新建实时入账单。"
    />
    <PublicCashCustodianSetupAlert
      :visible="Boolean(options?.publicCash.needsCustodianSetup)"
      action-context="登记核对日后实时增加余额的项目现金回流"
      inline-action
      @action="router.push('/资金账户?tab=handover')"
    />

    <div
      v-if="!loading && !loadError"
      class="fund-receipt-form"
    >
      <JgFormDraftBar
        v-if="!isResubmit"
        :draft="formDraft"
        :disabled="submitting || uploading"
      >
        <template #actions>
          <t-button
            size="small"
            variant="outline"
            :loading="formDraft.status.value === 'saving'"
            :disabled="submitting || uploading || formDraft.status.value === 'conflict'"
            @click="handleSaveDraftAndStartNext"
          >
            存稿并录下一笔
          </t-button>
        </template>
      </JgFormDraftBar>
      <t-alert
        v-if="draftRecheckWarnings.length"
        theme="warning"
        title="草稿恢复后已按最新账户核对日与合同列表复检，请确认后再提交"
        :message="draftRecheckWarnings.join('；')"
      />
      <t-card
        title="一、归属方式与接管基准日口径"
        :bordered="true"
      >
        <div class="fund-receipt-form__field">
          <label>资金归属方式（必填）</label>
          <t-radio-group
            v-model="form.attributionScope"
            :disabled="submitting"
            data-testid="cash-return-attribution-scope"
          >
            <t-radio-button value="project">归属具体项目</t-radio-button>
            <t-radio-button value="company_pool">多项目混池（公司统筹，不绑单一项目）</t-radio-button>
          </t-radio-group>
        </div>

        <t-alert
          v-if="form.attributionScope === 'company_pool'"
          theme="info"
          message="多项目混池模式：实收现金直接进入公共现金公司统筹资金池（全站项目可用），不绑定单一项目与合同、不冲减单一项目成本，手续费归属公司日常资金费用口径。"
        />

        <div class="fund-receipt-form__grid">
          <div
            v-if="form.attributionScope === 'project'"
            class="fund-receipt-form__field"
          >
            <label>所属项目（必填）</label>
            <t-select
              v-model="form.projectId"
              :options="projectOptions"
              filterable
              placeholder="请选择所属项目"
              :disabled="submitting"
            />
          </div>

          <div class="fund-receipt-form__field">
            <label>实际到账日期（必填）</label>
            <t-date-picker
              v-model="form.receivedOn"
              value-type="YYYY-MM-DD"
              :disabled="submitting"
            />
          </div>
        </div>

        <div
          v-if="options?.publicCash"
          class="fund-receipt-form__anchor-bar"
        >
          <span>公共现金最近余额核对日：<strong class="jg-mono-code">{{ options.publicCash.asOfDate || '尚未核对登记' }}</strong></span>
          <span>当前系统登记余额：<strong class="jg-money">{{ formatLedgerMoney(options.publicCash.balanceYuan) }}</strong></span>
        </div>

        <div class="fund-receipt-form__field">
          <label>余额口径（按核对基准日自动防错锁定）</label>
          <t-radio-group
            v-model="form.openingTreatment"
            :disabled="submitting"
          >
            <t-radio
              v-for="item in openingPolicy.openingTreatmentOptions.value"
              :key="item.value"
              :value="item.value"
              :disabled="item.disabled"
            >
              {{ item.label }}
            </t-radio>
          </t-radio-group>
          <p
            v-if="openingPolicy.postOpeningDisabledReason.value"
            class="fund-receipt-form__hint"
          >
            {{ openingPolicy.postOpeningDisabledReason.value }}
          </p>
          <p
            v-if="
              openingPolicy.includedInOpeningDisabledReason.value &&
                openingPolicy.includedInOpeningDisabledReason.value !== openingPolicy.postOpeningDisabledReason.value
            "
            class="fund-receipt-form__hint"
          >
            {{ openingPolicy.includedInOpeningDisabledReason.value }}
          </p>
        </div>

        <t-alert
          v-if="openingPolicy.sameDayReminder.value"
          theme="warning"
          :message="openingPolicy.sameDayReminder.value"
        />
        <t-alert
          v-if="openingPolicy.datePolicyError.value"
          theme="error"
          :message="openingPolicy.datePolicyError.value"
        />
      </t-card>

      <t-card
        title="二、回流来源、金额与成本冲减"
        :bordered="true"
      >
        <div class="fund-receipt-form__grid">
          <div
            v-if="form.attributionScope === 'project'"
            class="fund-receipt-form__field"
          >
            <label>来源类型（必填）</label>
            <t-select
              v-model="form.sourceKind"
              :options="sourceKindOptions"
              :disabled="submitting || loadingOptions"
              @change="onSourceKindChange"
            />
          </div>

          <div
            v-if="form.attributionScope === 'project' && form.sourceKind === 'inside_contract'"
            class="fund-receipt-form__field"
          >
            <label>关联表内合同（可选，仅已生效下游表内合同）</label>
            <t-select
              v-model="form.contractId"
              :options="insideContractChoices"
              clearable
              filterable
              placeholder="选择已生效表内合同"
              :disabled="submitting || loadingOptions"
              @change="onInsideContractChange"
            />
          </div>

          <div
            v-if="form.attributionScope === 'project' && form.sourceKind === 'inside_contract'"
            class="fund-receipt-form__field"
          >
            <label>关联我方主体公司（可选）</label>
            <t-select
              v-model="form.linkedCompanyEntityId"
              :options="companyChoices"
              clearable
              filterable
              placeholder="用于归属单家公司分账成本冲减"
              :disabled="submitting || loadingOptions"
            />
          </div>

          <div
            v-if="form.attributionScope === 'project' && form.sourceKind === 'outside_contract' && !isSelfOperatedProject"
            class="fund-receipt-form__field"
          >
            <label>关联表外合同（可选，含表外台账与历史接管表外合同）</label>
            <t-select
              v-model="form.outsideSelectionKey"
              :options="outsideContractChoices"
              clearable
              filterable
              placeholder="选择表外合同或历史接管表外合同"
              :disabled="submitting || loadingOptions"
              @change="onOutsideContractChange"
            />
          </div>

          <div class="fund-receipt-form__field">
            <label>对方单位 / 退回方名称（可选）</label>
            <t-input
              v-model="form.counterpartyName"
              placeholder="例如：XX 劳务公司或材料供应商"
              :disabled="submitting"
            />
          </div>
        </div>

        <t-alert
          v-if="showUnsettledHistoricalWarning"
          theme="warning"
          title="历史合同尚未登记已结算金额提醒"
          message="当前所选历史接管合同仅填写了历史预付/已付金额，历史已结算金额为 0（尚未计入项目已确认成本）。若此时勾选「同步冲减对应原成本」，会导致该项目或公司出现负成本；建议取消勾选「同步冲减对应原成本」，仅留存资金回流台账与凭证。"
        />

        <div class="fund-receipt-form__grid fund-receipt-form__grid--three">
          <div class="fund-receipt-form__field">
            <label>回流对应金额（元）</label>
            <JgMoneyInput
              :model-value="form.grossReturnedAmountYuan"
              unit="yuan"
              required
              placeholder="例如 50000.00"
              :disabled="submitting"
              @update:model-value="handleGrossAmountUpdate"
            />
          </div>

          <div class="fund-receipt-form__field">
            <label>实收现金金额（元）</label>
            <JgMoneyInput
              :model-value="form.netCashReceivedYuan"
              unit="yuan"
              required
              placeholder="例如 49900.00"
              :disabled="submitting"
              @update:model-value="handleNetAmountUpdate"
            />
          </div>

          <div class="fund-receipt-form__field">
            <label>手续费（元，可填 0）</label>
            <JgMoneyInput
              :model-value="form.handlingFeeYuan"
              unit="yuan"
              placeholder="0"
              :disabled="submitting"
              @update:model-value="handleFeeAmountUpdate"
            />
          </div>
        </div>

        <t-alert
          v-if="previewSummary"
          :theme="previewSummary.balanced ? 'info' : 'error'"
          :message="previewSummary.balanced
            ? `入账预览：回流对应金额 ${previewSummary.grossText} = 实收现金 ${previewSummary.netText} + 手续费 ${previewSummary.feeText}（${form.openingTreatment === 'included_in_opening' ? '已含当前核对余额，不动公共现金余额' : '实时增加公共现金余额'}）`
            : '金额不平衡：回流对应金额必须等于实收现金金额加上手续费。'"
        />

        <div
          v-if="form.attributionScope === 'project'"
          class="fund-receipt-form__field"
        >
          <t-checkbox
            v-model="form.reduceOriginalCost"
            :disabled="submitting"
          >
            同步冲减对应原成本（勾选项按回流对应金额冲减项目已确认成本，手续费计回项目成本；净减成本 = 实收现金金额）
          </t-checkbox>
        </div>
        <p
          v-else
          class="fund-receipt-form__hint"
        >
          多项目混池（公司统筹）模式不冲减单一项目或合同成本，手续费计入公司日常资金费用口径。
        </p>
      </t-card>

      <t-card
        title="三、到账核对依据、选填凭证与确认"
        :bordered="true"
      >
        <div class="fund-receipt-form__field">
          <label>实际到账核对文字依据（必填）</label>
          <t-textarea
            v-model="form.evidenceReference"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="请写明收款日期、交款人/转账流水号、银行或现金收据编号等核对依据"
            :disabled="submitting"
          />
        </div>

        <div class="fund-receipt-form__field">
          <label>凭证附件（可选，图片或 PDF）</label>
          <DurableFilePicker
            ref="evidencePickerRef"
            :model-value="stagedEvidenceFiles"
            :owner="auth.user?.id || 'fund-cash-return'"
            :scope="evidencePickerScope"
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            :limit-bytes="20 * 1024 * 1024"
            :disabled="uploading || submitting"
            :run-mutation="runAttachmentMutation"
            @update:model-value="onEvidenceFilesChange"
          />
          <div
            v-if="evidenceFile"
            class="fund-receipt-form__upload-row"
          >
            <span class="fund-receipt-form__file-name">
              已上传：{{ evidenceFile.originalName }}
            </span>
            <t-popconfirm
              theme="danger"
              content="确认移除该附件？"
              @confirm="clearEvidenceFile"
            >
              <t-button
                variant="text"
                theme="danger"
                size="small"
                :disabled="submitting"
              >
                移除附件
              </t-button>
            </t-popconfirm>
          </div>
        </div>

        <div class="fund-receipt-form__field">
          <label>备注说明（可选）</label>
          <t-textarea
            v-model="form.note"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可补充项目背景或特殊说明"
            :disabled="submitting"
          />
        </div>

        <div
          v-if="openingPolicy.requiresPasswordForCreate.value"
          class="fund-receipt-form__field"
        >
          <label>本人当前密码二次确认（一步生效必填，绝不缓存在本地）</label>
          <t-input
            v-model="form.confirmationPassword"
            type="password"
            autocomplete="off"
            placeholder="请输入本人登录密码以一步确认历史回流补录"
            :disabled="submitting"
          />
        </div>

        <t-alert
          v-if="submitError"
          theme="error"
          :message="submitError"
        />
      </t-card>
    </div>
    </template>

    <template
      v-if="!submittedResult && !loading && !loadError"
      #footer
    >
      <JgFormActionBar
        :missing-count="missingRequiredItems.length"
        :missing-items="missingRequiredItems"
        :amount-text="actionBarAmountText"
        amount-label="实收现金"
        cancel-label="取消返回"
        draft-label="保存草稿"
        :show-draft="!isResubmit || isDraftEntityEdit"
        :primary-label="primaryActionLabel"
        :busy="submitting || savingEntityDraft"
        :draft-loading="isDraftEntityEdit ? savingEntityDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="savingEntityDraft || uploading || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="savingEntityDraft || uploading || Boolean(openingPolicy.datePolicyError.value)"
        @cancel="router.push('/资金账户?tab=cash-returns')"
        @save-draft="handleActionBarSaveDraft"
        @submit="submit"
      />
    </template>
  </JgActionPageShell>
</template>

<style scoped>
.fund-receipt-form {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.fund-receipt-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}

.fund-receipt-form__grid--three {
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
}

.fund-receipt-form__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-sm);
}

.fund-receipt-form__field label {
  font-size: var(--jg-font-size-body);
  font-weight: 500;
  color: var(--jg-color-text-secondary);
}

.fund-receipt-form__anchor-bar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-sm) var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.fund-receipt-form__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.fund-receipt-form__upload-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
}

.fund-receipt-form__file-picker {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-xs) var(--jg-space-md);
  border: 1px dashed var(--jg-color-border-strong);
  border-radius: var(--jg-radius-control);
  cursor: pointer;
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-body);
}

.fund-receipt-form__file-picker input {
  display: none;
}

.fund-receipt-form__file-name {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

:deep(.t-date-picker) {
  width: 100%;
}
</style>
