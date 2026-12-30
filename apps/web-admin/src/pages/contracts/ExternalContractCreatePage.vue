<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { isDirectPaymentContract, normalizeContractTypeKey } from "@jiangkong/shared-domain";
import { toastSuccess } from "../../lib/feedback-toast";
import {
  createExternalContractApplication,
  getExternalContractApplicationDetail,
  submitExternalContractApplication,
  updateExternalContractApplication,
  uploadExternalContractApplicationFile,
  type ExternalContractApplicationType,
  type ExternalContractTypeKey
} from "../../api/external-contract-application.api";
import { normalizeExternalContractDetail } from "./external-contract-detail.normalize";
import { fetchContractCreateProjects } from "../../api/project-operating.api";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode
} from "../../api/project-operating-profile.api";
import { fetchProjectOwnerContracts } from "../../api/project-owner-contract.api";
import { fetchActiveCompanyEntities, type CompanyEntityModel } from "../../api/company-entity.api";
import { fetchContractCounterparties } from "../../api/contract-economic-review.api";
import { listBusinessParties } from "../../api/contract-workbench.api";
import {
  applyCounterpartyBankAutoFill,
  fetchCounterpartyBankInfo,
  isPayeeAccountNameMismatch
} from "../../lib/counterparty-bank-autofill";
import type { ProjectOptionReadModel } from "../../api/core-flow-read.types";
import { formatUnknownApiError } from "../../api/error-message";
import { APPROVAL_SUBMIT_SMS_DIGEST_HINT } from "../../lib/duty-sms-status";
import { centsTextToInputYuanText, yuanTextToCentsText } from "../../lib/money";
import { vInputMode } from "../../lib/input-mode";
import {
  CONTRACT_DOCUMENT_WITH_OFFICE_ACCEPT,
  validateContractDocumentFile
} from "../../components/file-upload-policy.config";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgContractTypeSettlementPicker from "../../components/JgContractTypeSettlementPicker.vue";
import {
  contractTypeSelectionIncompleteMessage,
  type ContractPrimaryCategoryKey
} from "../../components/contract-type-picker.config";
import JgFileUploader, { type JgFileUploadResult, type JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgSubmitResult, { resolveApprovalSmsTimingHint } from "../../components/JgSubmitResult.vue";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import {
  CONTRACT_PRICING_MODE_OPTIONS,
  pricingModeToAmountNature,
  resolvePricingModeValue
} from "../../lib/contract-pricing-mode";

const route = useRoute();
const router = useRouter();

const editId = computed(() =>
  typeof route.query.editId === "string" && route.query.editId.trim()
    ? route.query.editId.trim()
    : ""
);

const applicationType = ref<ExternalContractApplicationType>(
  route.query.type === "upward" ? "upward" : "outside"
);
const projectId = ref(typeof route.query.projectId === "string" ? route.query.projectId : "");
const contractTypeKey = ref<ExternalContractTypeKey | "">("");
const contractTypePickerResetKey = ref(0);
const contractTypePickerRef = ref<{
  primaryCategory: ContractPrimaryCategoryKey | "";
  reset?: () => void;
} | null>(null);
const contractName = ref("");
const paperContractNumber = ref("");
const counterpartyName = ref("");
const counterpartyVersionId = ref("");
const counterpartyContactName = ref("");
const counterpartyContactPhone = ref("");
const counterpartyBankName = ref("");
const counterpartyBankAccountName = ref("");
const counterpartyBankAccountNo = ref("");
const companyEntityId = ref("");
const pricingMode = ref<string>("固定总价");
const amountNature = computed<"fixed" | "uncapped">(() =>
  pricingModeToAmountNature(pricingMode.value)
);
const amountYuan = ref("");
const taxRatePercent = ref("");
const summary = ref("");
const paymentTermsSummary = ref("");
const advanceAllowed = ref(false);
const advanceLimitYuan = ref("");
const advanceTermsSummary = ref("");

interface UploadedDraftFile {
  id: string;
  originalName: string;
  sizeBytes: number;
}
const draftUploaderItems = ref<JgUploaderFileItem[]>([]);
const draftFiles = computed<UploadedDraftFile[]>(() =>
  draftUploaderItems.value
    .filter((item): item is JgUploaderFileItem & { fileId: string } =>
      Boolean(item.fileId) && item.uploadState !== "uploading" && item.uploadState !== "failed"
    )
    .map((item) => ({
      id: item.fileId,
      originalName: item.fileName,
      sizeBytes: item.sizeBytes ?? 0
    }))
);
const uploadingFile = computed(() =>
  draftUploaderItems.value.some((item) => item.uploadState === "uploading")
);
const hasFailedDraftUploads = computed(() =>
  draftUploaderItems.value.some((item) => item.uploadState === "failed")
);

function cleanupUncommittedDraftUploads() {
  for (const item of draftUploaderItems.value) {
    if (item.uploadedInSession && item.fileId) {
      void discardUnlinkedPrivateFileWithCapability(item.fileId);
    }
  }
}

onBeforeUnmount(() => {
  cleanupUncommittedDraftUploads();
});

const projects = ref<ProjectOptionReadModel[]>([]);
const companyEntities = ref<CompanyEntityModel[]>([]);
const counterparties = ref<Array<{ name: string; versionId?: string }>>([]);
const constructionEnterpriseName = ref("");
const constructionEnterpriseLoading = ref(false);
const isSelfOperatedProject = ref(false);
let projectScopeSeq = 0;
const loading = ref(false);
const saving = ref(false);
const submittingForApproval = ref(false);
const errorText = ref("");
const submittedResult = ref<{
  code: string;
  title: string;
  subtitle: string;
  amountCents?: string;
  amountText?: string;
  businessTypeLabel: string;
  scopeLabel: string;
  payerName: string;
  payeeLabel: string;
  payeeName: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);
const typeSwitchDialogVisible = ref(false);
const pendingApplicationType = ref<ExternalContractApplicationType | "">("");
const projectSwitchDialogVisible = ref(false);
const pendingProjectId = ref("");
const initialFormSignature = ref("");
const currentFormSignature = computed(() =>
  JSON.stringify({
    applicationType: applicationType.value,
    projectId: projectId.value,
    contractTypeKey: contractTypeKey.value,
    contractName: contractName.value,
    paperContractNumber: paperContractNumber.value,
    counterpartyName: counterpartyName.value,
    counterpartyContactName: counterpartyContactName.value,
    counterpartyContactPhone: counterpartyContactPhone.value,
    counterpartyBankName: counterpartyBankName.value,
    counterpartyBankAccountName: counterpartyBankAccountName.value,
    counterpartyBankAccountNo: counterpartyBankAccountNo.value,
    companyEntityId: companyEntityId.value,
    pricingMode: pricingMode.value,
    amountYuan: amountYuan.value,
    taxRatePercent: taxRatePercent.value,
    summary: summary.value,
    paymentTermsSummary: paymentTermsSummary.value,
    advanceAllowed: advanceAllowed.value,
    advanceLimitYuan: advanceLimitYuan.value,
    advanceTermsSummary: advanceTermsSummary.value,
    draftFiles: draftFiles.value.map((f) => f.id)
  })
);
const leaveGuard = useUnsavedChangesGuard({
  isDirty: computed(() => Boolean(initialFormSignature.value) && currentFormSignature.value !== initialFormSignature.value),
  message: "当前表外/对上合同申请有未保存的内容，离开后已填写的信息将丢失，确定要离开吗？"
});

function onContractTypeChange(nextValue: string) {
  contractTypeKey.value = nextValue as ExternalContractTypeKey | "";
}

watch(applicationType, (next) => {
  if (next === "upward") {
    if (isDirectPaymentContract(contractTypeKey.value)) {
      contractTypeKey.value = "other";
    }
    advanceAllowed.value = false;
    advanceLimitYuan.value = "";
    advanceTermsSummary.value = "";
  }
});

watch(contractTypeKey, (nextKey) => {
  if (isDirectPaymentContract(nextKey)) {
    advanceAllowed.value = false;
    advanceLimitYuan.value = "";
    advanceTermsSummary.value = "";
  }
});

watch(projectId, async (nextProjectId) => {
  const seq = ++projectScopeSeq;
  constructionEnterpriseName.value = "";
  counterparties.value = [];
  isSelfOperatedProject.value = false;
  if (!nextProjectId) return;
  constructionEnterpriseLoading.value = true;
  try {
    const [ownerRes, partyRes, profileRes] = await Promise.all([
      fetchProjectOwnerContracts(nextProjectId).catch(() => null),
      fetchContractCounterparties(nextProjectId).catch(() => []),
      fetchProjectOperatingProfile(nextProjectId).catch(() => null)
    ]);
    if (seq !== projectScopeSeq) return;
    isSelfOperatedProject.value =
      resolveProjectContractingMode(profileRes) === "self_operated";
    constructionEnterpriseName.value = ownerRes?.constructionEnterprise?.name ?? "";
    counterparties.value = (Array.isArray(partyRes) ? partyRes : []).map((p) => ({
      name: p.label,
      versionId: undefined
    }));
  } finally {
    if (seq === projectScopeSeq) {
      constructionEnterpriseLoading.value = false;
    }
  }
}, { immediate: true });

let loadInitialSeq = 0;

function resetFormFieldsForCreateMode() {
  submittedResult.value = null;
  applicationType.value = route.query.type === "upward" ? "upward" : "outside";
  projectId.value = typeof route.query.projectId === "string" ? route.query.projectId : "";
  contractTypeKey.value = "";
  contractTypePickerResetKey.value += 1;
  contractName.value = "";
  paperContractNumber.value = "";
  counterpartyName.value = "";
  counterpartyVersionId.value = "";
  counterpartyContactName.value = "";
  counterpartyContactPhone.value = "";
  counterpartyBankName.value = "";
  counterpartyBankAccountName.value = "";
  counterpartyBankAccountNo.value = "";
  companyEntityId.value = "";
  pricingMode.value = "固定总价";
  amountYuan.value = "";
  taxRatePercent.value = "";
  summary.value = "";
  paymentTermsSummary.value = "";
  advanceAllowed.value = false;
  advanceLimitYuan.value = "";
  advanceTermsSummary.value = "";
  cleanupUncommittedDraftUploads();
  draftUploaderItems.value = [];
  counterpartyBankAutoFillHint.value = "";
  errorText.value = "";
}

async function loadInitialData() {
  const seq = ++loadInitialSeq;
  const targetEditId = editId.value;
  submittedResult.value = null;
  loading.value = true;
  errorText.value = "";
  try {
    const [projectList, companyList] = await Promise.all([
      fetchContractCreateProjects(),
      fetchActiveCompanyEntities().catch(() => [] as CompanyEntityModel[])
    ]);
    if (seq !== loadInitialSeq || targetEditId !== editId.value) return;
    projects.value = projectList;
    companyEntities.value = companyList;

    if (targetEditId) {
      const detail = normalizeExternalContractDetail(
        await getExternalContractApplicationDetail(targetEditId)
      );
      if (seq !== loadInitialSeq || targetEditId !== editId.value) return;
      applicationType.value = detail.applicationType;
      projectId.value = detail.project.id;
      contractTypeKey.value =
        normalizeContractTypeKey(detail.contractTypeKey, {
          relationship: detail.applicationType === "upward" ? "upward" : "outside"
        }) ?? "other";
      contractName.value = detail.contractName;
      paperContractNumber.value = detail.paperContractNumber ?? "";
      counterpartyName.value = detail.counterpartyName;
      counterpartyVersionId.value = detail.counterpartyVersionId ?? "";
      counterpartyContactName.value = detail.counterpartyContactName ?? "";
      counterpartyContactPhone.value = detail.counterpartyContactPhone ?? "";
      counterpartyBankName.value = detail.counterpartyBankName ?? "";
      counterpartyBankAccountName.value = detail.counterpartyBankAccountName ?? "";
      counterpartyBankAccountNo.value = detail.counterpartyBankAccountNo ?? "";
      companyEntityId.value = detail.companyEntityId ?? "";
      pricingMode.value = resolvePricingModeValue(undefined, detail.amountNature, "固定总价");
      amountYuan.value = detail.amountCents ? centsTextToInputYuanText(detail.amountCents) : "";
      taxRatePercent.value =
        detail.taxRateBps !== null && detail.taxRateBps !== undefined
          ? String(detail.taxRateBps / 100)
          : "";
      summary.value = detail.summary;
      paymentTermsSummary.value = detail.paymentTermsSummary ?? "";
      advanceAllowed.value = detail.advanceAllowed;
      advanceLimitYuan.value = detail.advanceLimitCents
        ? centsTextToInputYuanText(detail.advanceLimitCents)
        : "";
      advanceTermsSummary.value = detail.advanceTermsSummary ?? "";
      cleanupUncommittedDraftUploads();
      draftUploaderItems.value = detail.draftFiles.map((f) => ({
        id: f.fileId,
        fileId: f.fileId,
        fileName: f.originalName,
        mimeType: f.mimeType || undefined,
        sizeBytes: f.sizeBytes,
        uploadState: "uploaded",
        uploadedInSession: false
      }));
      constructionEnterpriseName.value = detail.affiliateNameSnapshot;
      counterpartyBankAutoFillHint.value = "";
    } else {
      resetFormFieldsForCreateMode();
      if (!projectId.value && projectList.length === 1) {
        projectId.value = projectList[0].id;
      }
    }
    initialFormSignature.value = currentFormSignature.value;
    leaveGuard.resetSubmitted();
  } catch (err) {
    if (seq !== loadInitialSeq || targetEditId !== editId.value) return;
    errorText.value = formatUnknownApiError(err, "加载页面基础资料失败");
  } finally {
    if (seq === loadInitialSeq) {
      loading.value = false;
    }
  }
}

watch(editId, (nextEditId, prevEditId) => {
  if (nextEditId === prevEditId) return;
  void loadInitialData();
});

const counterpartyBankAutoFillHint = ref("");
const counterpartyAccountMismatch = computed(() =>
  applicationType.value === "outside" &&
  isPayeeAccountNameMismatch(counterpartyName.value, counterpartyBankAccountName.value)
);
let counterpartyBankLookupSeq = 0;

async function handleCounterpartyPick(name: string) {
  counterpartyName.value = name;
  const matched = counterparties.value.find((p) => p.name === name);
  counterpartyVersionId.value = matched?.versionId ?? "";
  counterpartyBankAutoFillHint.value = "";
  const normalized = name.trim();
  if (!normalized || applicationType.value !== "outside") return;
  const seq = ++counterpartyBankLookupSeq;
  try {
    const listed = (await listBusinessParties(normalized)) as Array<{
      id?: string;
      name?: string;
      status?: string;
    }>;
    if (seq !== counterpartyBankLookupSeq || counterpartyName.value.trim() !== normalized) return;
    const exact = listed.find((item) => item.status === "active" && item.name === normalized);
    if (!exact?.id) return;
    const info = await fetchCounterpartyBankInfo(exact.id);
    if (seq !== counterpartyBankLookupSeq || counterpartyName.value.trim() !== normalized) return;
    const result = applyCounterpartyBankAutoFill(
      {
        accountName: counterpartyBankAccountName.value,
        bankName: counterpartyBankName.value,
        bankAccount: counterpartyBankAccountNo.value,
        contactName: counterpartyContactName.value,
        contactPhone: counterpartyContactPhone.value
      },
      info
    );
    if (result.filledAny) {
      if (result.patch.contactName) counterpartyContactName.value = result.patch.contactName;
      if (result.patch.contactPhone) counterpartyContactPhone.value = result.patch.contactPhone;
      if (result.patch.bankName) counterpartyBankName.value = result.patch.bankName;
      if (result.patch.accountName) counterpartyBankAccountName.value = result.patch.accountName;
      if (result.patch.bankAccount) counterpartyBankAccountNo.value = result.patch.bankAccount;
      counterpartyBankAutoFillHint.value = result.hint;
    }
  } catch {
    // Auto-fill is best-effort; never interrupt manual input.
  }
}

async function handleUploadFilesChange(file: File): Promise<JgFileUploadResult> {
  const formatError = validateContractDocumentFile(file);
  if (formatError) {
    errorText.value = formatError;
    throw new Error(formatError);
  }
  errorText.value = "";
  try {
    const uploaded = await uploadExternalContractApplicationFile(file);
    return {
      fileId: uploaded.id,
      fileName: uploaded.originalName,
      mimeType: file.type || undefined,
      sizeBytes: uploaded.sizeBytes
    };
  } catch (err) {
    errorText.value = formatUnknownApiError(err, "上传待审合同文档失败");
    throw err;
  }
}

function handleDraftUploaderError(errMessage: string) {
  if (errMessage) {
    errorText.value = errMessage;
  }
}

function buildPayload() {
  if (!projectId.value) throw new Error("请选择所属项目");
  if (isSelfOperatedProject.value) {
    throw new Error("自营总包项目仅办理表内合同，无表外/对上合同");
  }
  const resolvedContractTypeKey = contractTypeKey.value.trim() as ExternalContractTypeKey | "";
  if (!resolvedContractTypeKey) {
    throw new Error(
      contractTypeSelectionIncompleteMessage(
        contractTypePickerRef.value?.primaryCategory ?? "",
        contractTypeKey.value,
        applicationType.value === "upward" ? "upward" : "outside"
      )
    );
  }
  if (!contractName.value.trim()) throw new Error("请填写合同名称");
  if (!summary.value.trim()) throw new Error("请填写合同主要内容与权利义务摘要");

  let amountCents: string | undefined;
  if (amountNature.value === "fixed") {
    const parsed = yuanTextToCentsText(amountYuan.value.trim());
    if (!parsed || BigInt(parsed) <= 0n) {
      throw new Error("固定金额合同请填写大于 0 的合同金额（元）");
    }
    amountCents = parsed;
  }

  let advanceLimitCents: string | undefined;
  const allowAdvance =
    applicationType.value === "outside" &&
    !isDirectPaymentContract(contractTypeKey.value) &&
    advanceAllowed.value;
  if (allowAdvance) {
    const parsedAdv = yuanTextToCentsText(advanceLimitYuan.value.trim());
    if (!parsedAdv || BigInt(parsedAdv) <= 0n) {
      throw new Error("请填写大于 0 的预付款上限金额（元）");
    }
    advanceLimitCents = parsedAdv;
  }

  const taxRateTrimmed = taxRatePercent.value.trim();
  const taxRateBps =
    taxRateTrimmed !== "" && Number.isFinite(Number(taxRateTrimmed))
      ? Math.round(Number(taxRateTrimmed) * 100)
      : undefined;

  if (applicationType.value === "outside" && !counterpartyName.value.trim()) {
    throw new Error("请填写或选择下游合作单位名称");
  }
  if (applicationType.value === "upward" && !companyEntityId.value) {
    throw new Error("请选择我方参与公司（乙方）");
  }

  return {
    applicationType: applicationType.value,
    projectId: projectId.value,
    contractTypeKey: resolvedContractTypeKey,
    contractName: contractName.value.trim(),
    paperContractNumber: paperContractNumber.value.trim() || undefined,
    counterpartyName:
      applicationType.value === "outside" ? counterpartyName.value.trim() : undefined,
    counterpartyVersionId:
      applicationType.value === "outside" && counterpartyVersionId.value
        ? counterpartyVersionId.value
        : undefined,
    counterpartyContactName: counterpartyContactName.value.trim() || undefined,
    counterpartyContactPhone: counterpartyContactPhone.value.trim() || undefined,
    counterpartyBankName: counterpartyBankName.value.trim() || undefined,
    counterpartyBankAccountName: counterpartyBankAccountName.value.trim() || undefined,
    counterpartyBankAccountNo: counterpartyBankAccountNo.value.trim() || undefined,
    companyEntityId:
      applicationType.value === "upward" ? companyEntityId.value : undefined,
    amountNature: amountNature.value,
    amountCents,
    taxRateBps,
    summary: summary.value.trim(),
    paymentTermsSummary: paymentTermsSummary.value.trim() || undefined,
    advanceAllowed: allowAdvance,
    advanceLimitCents,
    advanceTermsSummary: allowAdvance
      ? advanceTermsSummary.value.trim()
      : undefined,
    draftFileIds: draftFiles.value.map((f) => f.id)
  };
}

function applyApplicationTypeSwitch(next: ExternalContractApplicationType) {
  applicationType.value = next;
  if (next === "upward") {
    counterpartyName.value = "";
    counterpartyVersionId.value = "";
    counterpartyContactName.value = "";
    counterpartyContactPhone.value = "";
    counterpartyBankName.value = "";
    counterpartyBankAccountName.value = "";
    counterpartyBankAccountNo.value = "";
    advanceAllowed.value = false;
    advanceLimitYuan.value = "";
    advanceTermsSummary.value = "";
    if (isDirectPaymentContract(contractTypeKey.value)) {
      contractTypeKey.value = "other";
    }
  } else {
    companyEntityId.value = "";
  }
}

function handleApplicationTypeSelect(rawNext: unknown) {
  const next = rawNext === "upward" ? "upward" : "outside";
  if (next === applicationType.value) return;
  const hasPartyData = Boolean(
    editId.value ||
      counterpartyName.value.trim() ||
      companyEntityId.value ||
      advanceAllowed.value
  );
  if (hasPartyData) {
    pendingApplicationType.value = next;
    typeSwitchDialogVisible.value = true;
    return;
  }
  applyApplicationTypeSwitch(next);
}

function cancelApplicationTypeSwitch() {
  typeSwitchDialogVisible.value = false;
  pendingApplicationType.value = "";
}

function confirmApplicationTypeSwitch() {
  const next = pendingApplicationType.value;
  typeSwitchDialogVisible.value = false;
  pendingApplicationType.value = "";
  if (!next || next === applicationType.value) return;
  applyApplicationTypeSwitch(next);
}

function handleProjectSelect(rawNext: unknown) {
  const next = typeof rawNext === "string" ? rawNext : "";
  if (next === projectId.value) return;
  if (projectId.value && next && (editId.value || companyEntityId.value || counterpartyVersionId.value)) {
    pendingProjectId.value = next;
    projectSwitchDialogVisible.value = true;
    return;
  }
  projectId.value = next;
}

function cancelProjectSwitch() {
  projectSwitchDialogVisible.value = false;
  pendingProjectId.value = "";
}

function confirmProjectSwitch() {
  const next = pendingProjectId.value;
  projectSwitchDialogVisible.value = false;
  pendingProjectId.value = "";
  if (!next || next === projectId.value) return;
  companyEntityId.value = "";
  counterpartyVersionId.value = "";
  projectId.value = next;
}

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!projectId.value) items.push("所属项目");
  if (!contractTypeKey.value.trim()) items.push("合同类型与结算方式");
  if (applicationType.value === "outside" && !counterpartyName.value.trim()) {
    items.push("乙方（下游合作单位）");
  }
  if (applicationType.value === "upward" && !companyEntityId.value) {
    items.push("乙方（我方参与公司）");
  }
  if (!contractName.value.trim()) items.push("合同名称");
  if (amountNature.value === "fixed" && !amountYuan.value.trim()) {
    items.push("合同金额（元）");
  }
  if (!summary.value.trim()) items.push("合同主要内容与权利义务摘要");
  if (!draftFiles.value.length) items.push("待审合同文档附件");
  return items;
});

const actionBarAmountCents = computed(() => {
  if (amountNature.value !== "fixed" || !amountYuan.value.trim()) return undefined;
  try {
    return yuanTextToCentsText(amountYuan.value.trim()) || undefined;
  } catch {
    return undefined;
  }
});

function handleCreateAnother() {
  submittedResult.value = null;
  contractTypeKey.value = "";
  contractTypePickerResetKey.value += 1;
  contractName.value = "";
  paperContractNumber.value = "";
  counterpartyName.value = "";
  counterpartyVersionId.value = "";
  counterpartyContactName.value = "";
  counterpartyContactPhone.value = "";
  counterpartyBankName.value = "";
  counterpartyBankAccountName.value = "";
  counterpartyBankAccountNo.value = "";
  companyEntityId.value = "";
  pricingMode.value = "固定总价";
  amountYuan.value = "";
  taxRatePercent.value = "";
  summary.value = "";
  paymentTermsSummary.value = "";
  advanceAllowed.value = false;
  advanceLimitYuan.value = "";
  advanceTermsSummary.value = "";
  draftUploaderItems.value = [];
  errorText.value = "";
  initialFormSignature.value = currentFormSignature.value;
  leaveGuard.resetSubmitted();
}

async function handleSave(andSubmit: boolean) {
  errorText.value = "";
  if (uploadingFile.value) {
    errorText.value = "待审合同文档正在上传，请等待上传完成";
    return;
  }
  if (hasFailedDraftUploads.value) {
    errorText.value = "存在上传失败的待审合同文档，请点击重试或移除后再提交";
    return;
  }
  if (andSubmit && !draftFiles.value.length) {
    errorText.value = "送审前请至少上传 1 份待审合同草稿文档（PDF、Word、Excel 或图片）";
    return;
  }
  saving.value = true;
  submittingForApproval.value = andSubmit;
  try {
    const payload = buildPayload();
    let appId = editId.value;
    let applicationCode = "";
    if (appId) {
      await updateExternalContractApplication(appId, payload);
    } else {
      const created = await createExternalContractApplication(payload);
      appId = created.id;
      applicationCode = created.applicationCode;
    }
    draftUploaderItems.value = draftUploaderItems.value.map((item) => ({
      ...item,
      uploadedInSession: false
    }));

    if (andSubmit) {
      const submitted = await submitExternalContractApplication(appId);
      applicationCode = submitted.applicationCode || applicationCode;
      toastSuccess(`已提交我方审批，审批人将在审批中心收到待办；${APPROVAL_SUBMIT_SMS_DIGEST_HINT}`);
      leaveGuard.markSubmitted();
      const projectName = projects.value.find((p) => p.id === projectId.value)?.name ?? "";
      const payeeName =
        applicationType.value === "outside"
          ? counterpartyName.value.trim()
          : (companyEntities.value.find((c) => c.id === companyEntityId.value)?.name ?? "");
      submittedResult.value = {
        code: applicationCode,
        title: applicationType.value === "outside" ? "表外合同申请已提交审批" : "对上合同申请已提交审批",
        subtitle:
          applicationType.value === "outside"
            ? "已进入审批中心串联审批流程，终审通过后待双方签章并上传扫描件归档生效。"
            : "已进入审批中心串联审批流程，终审通过后经综合部确认用章并归档生效。",
        amountCents: payload.amountCents,
        amountText: payload.amountNature === "uncapped" ? "无固定总价敞口" : undefined,
        businessTypeLabel: applicationType.value === "outside" ? "表外合同（送审）" : "对上合同（送审）",
        scopeLabel: projectName,
        payerName: constructionEnterpriseName.value,
        payeeLabel: applicationType.value === "outside" ? "乙方（下游合作单位）" : "乙方（我方参与公司）",
        payeeName,
        approvalRoute: ["合同送审提交", "审批中心串联审批", "终审通过后签章归档"],
        smsTimingHint: resolveApprovalSmsTimingHint(),
        detailPath: `/合同工作台/表外对上/${encodeURIComponent(appId)}`
      };
      return;
    }

    toastSuccess("合同申请草稿已保存");
    leaveGuard.markSubmitted();
    await router.push(`/合同工作台/表外对上/${encodeURIComponent(appId)}`);
  } catch (err) {
    errorText.value = formatUnknownApiError(err, andSubmit ? "保存并提交审批失败" : "保存草稿失败");
  } finally {
    saving.value = false;
    submittingForApproval.value = false;
  }
}

onMounted(() => {
  void loadInitialData();
});
</script>

<template>
  <JgActionPageShell
    :title="editId ? '编辑表外 / 对上合同（送审）' : '新建表外 / 对上合同（送审）'"
    subtitle="新建合同（送审）· 适用于尚未签章的表外合同（施工企业 ↔ 下游）或对上合同（施工企业 ↔ 我方），上传合同草稿走完审批后再盖章归档。"
    :business-code="submittedResult ? submittedResult.code : ''"
    :status-label="submittedResult ? '审批中' : ''"
    :status-tone="submittedResult ? 'primary' : 'default'"
    back-to="/合同工作台"
    back-label="返回合同工作台"
    :busy="saving"
    :sticky-footer="!submittedResult"
    wide
  >
    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-cents="submittedResult.amountCents"
      :amount-text="submittedResult.amountText"
      amount-label="合同金额"
      :business-type-label="submittedResult.businessTypeLabel"
      :scope-label="submittedResult.scopeLabel"
      payer-label="甲方（施工企业）"
      :payer-name="submittedResult.payerName"
      :payee-label="submittedResult.payeeLabel"
      :payee-name="submittedResult.payeeName"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续新建"
      :show-create-another="!editId"
      secondary-action-label="返回合同工作台"
      secondary-action-to="/合同工作台"
      @create-another="handleCreateAnother"
    />

    <div
      v-else
      class="ext-create-page"
    >
      <t-card :bordered="true" class="ext-create-card">

      <t-alert
        v-if="errorText"
        theme="error"
        :message="errorText"
        class="ext-alert"
      />

      <t-alert
        v-if="isSelfOperatedProject"
        theme="warning"
        title="自营总包项目仅办理表内合同，无表外/对上合同"
        message="当前所选项目为我方自营总包项目，不设外部施工企业，请改由「新建表内合同（送审）」办理我方与下游合同。"
        class="ext-alert"
      >
        <template #operation>
          <t-button
            size="small"
            variant="outline"
            @click="router.push('/合同工作台/新建')"
          >
            前往新建表内合同
          </t-button>
        </template>
      </t-alert>

      <t-alert
        theme="info"
        class="ext-alert"
        :message="
          applicationType === 'outside'
            ? '表外合同说明：甲方为本项目绑定的施工企业，乙方为下游合作单位。终审通过后无需走我方综合部用章，待双方线下签章后上传扫描件由合同部主管确认归档生效（归档时自动入合作单位档案并按合同类型分类）。'
            : '对上合同说明：甲方为本项目绑定的施工企业，乙方为我方参与公司。终审通过后需经综合部确认我方用章，双方签章归档后进入对上往来台账，不重复计入项目下游成本。'
        "
      />

      <t-form label-align="top" :disabled="loading || saving">
        <div class="ext-grid-2">
          <t-form-item label="合同签约分类" required-mark>
            <t-radio-group
              :model-value="applicationType"
              variant="default-filled"
              :disabled="loading || saving || isSelfOperatedProject"
              data-testid="ext-application-type-radio"
              @change="handleApplicationTypeSelect"
            >
              <t-radio-button value="outside">表外合同（施工企业 ↔ 下游）</t-radio-button>
              <t-radio-button value="upward">对上合同（施工企业 ↔ 我方公司）</t-radio-button>
            </t-radio-group>
          </t-form-item>

          <t-form-item label="所属项目" required-mark>
            <t-select
              :model-value="projectId"
              filterable
              :disabled="loading || saving"
              placeholder="请选择所属项目"
              data-testid="ext-project-select"
              @change="handleProjectSelect"
            >
              <t-option
                v-for="item in projects"
                :key="item.id"
                :value="item.id"
                :label="`${item.name}（${item.code}）`"
              />
            </t-select>
          </t-form-item>
        </div>

        <div class="ext-grid-2">
          <t-form-item label="甲方（施工企业，按项目自动锁定）">
            <t-input
              :model-value="
                constructionEnterpriseLoading
                  ? '正在读取项目绑定的施工企业...'
                  : isSelfOperatedProject
                    ? '自营总包项目无外部施工企业，请改办表内合同'
                    : constructionEnterpriseName || '请先选择已绑定施工企业的项目'
              "
              readonly
            />
          </t-form-item>

          <t-form-item
            v-if="applicationType === 'outside'"
            label="乙方（下游合作单位，可搜索已有档案或直接输入新单位）"
            required-mark
          >
            <t-input
              v-model="counterpartyName"
              placeholder="请输入下游合作单位全称"
              @change="(val: unknown) => handleCounterpartyPick(String(val ?? ''))"
            />
            <div v-if="counterparties.length" class="ext-party-picker">
              <t-select
                :model-value="counterpartyName"
                filterable
                clearable
                placeholder="或从既有合作单位档案中快捷选择"
                @change="(val: unknown) => val && handleCounterpartyPick(String(val))"
              >
                <t-option
                  v-for="party in counterparties"
                  :key="party.name"
                  :value="party.name"
                  :label="party.name"
                />
              </t-select>
            </div>
          </t-form-item>

          <t-form-item v-else label="乙方（我方参与公司）" required-mark>
            <t-select v-model="companyEntityId" filterable placeholder="请选择我方参与公司">
              <t-option
                v-for="company in companyEntities"
                :key="company.id"
                :value="company.id"
                :label="company.name"
              />
            </t-select>
          </t-form-item>
        </div>

        <t-form-item label="合同类型（决定审批路线、合作单位分类与结算口径）" required-mark>
          <JgContractTypeSettlementPicker
            ref="contractTypePickerRef"
            :model-value="contractTypeKey"
            :relationship="applicationType === 'upward' ? 'upward' : 'outside'"
            :disabled="loading || saving"
            :reset-key="contractTypePickerResetKey"
            test-id-prefix="ext-contract-type-picker"
            @update:model-value="onContractTypeChange"
          />
        </t-form-item>

        <div class="ext-grid-2">
          <t-form-item label="合同名称" required-mark>
            <t-input v-model="contractName" placeholder="例如：XX项目钢筋采购合同" />
          </t-form-item>

          <t-form-item label="纸面/对方合同编号（选填，归档时也可补录）">
            <t-input v-model="paperContractNumber" placeholder="送审阶段可留空" />
          </t-form-item>
        </div>

        <div class="ext-grid-3">
          <t-form-item label="计价方式" required-mark>
            <t-select
              v-model="pricingMode"
              :options="CONTRACT_PRICING_MODE_OPTIONS"
              placeholder="请选择计价方式"
            />
          </t-form-item>

          <t-form-item v-if="amountNature === 'fixed'" label="合同金额（元）" required-mark>
            <JgMoneyInput
              v-model="amountYuan"
              unit="yuan"
              required
              :disabled="loading || saving"
              placeholder="例如：500000.00"
              aria-label="合同金额（元）"
            />
          </t-form-item>

          <t-form-item label="参考税率（%，选填）">
            <t-input v-model="taxRatePercent" v-input-mode="'decimal'" placeholder="例如：13 或 9 或 3" />
          </t-form-item>
        </div>

        <t-alert
          v-if="amountNature === 'uncapped'"
          theme="warning"
          title="无固定总价敞口合同送审提示"
          message="本合同为无固定总价敞口合同，不计入项目固定下游合同总额数值；送审后系统将显著提醒审批人重点核对单价及后续实际结算规模。"
          class="ext-section"
        />

        <div v-if="applicationType === 'outside'" class="ext-subsection">
          <div class="ext-subsection-title">下游合作单位补充资料（选填，归档入库时自动带入单位档案）</div>
          <div class="ext-grid-3">
            <t-form-item label="联系人">
              <t-input v-model="counterpartyContactName" placeholder="选填" />
            </t-form-item>
            <t-form-item label="联系电话">
              <t-input v-model="counterpartyContactPhone" placeholder="选填" />
            </t-form-item>
            <t-form-item label="开户银行">
              <t-input v-model="counterpartyBankName" placeholder="选填" />
            </t-form-item>
            <t-form-item label="银行户名">
              <t-input v-model="counterpartyBankAccountName" placeholder="选填" />
            </t-form-item>
            <t-form-item label="银行账号">
              <t-input v-model="counterpartyBankAccountNo" placeholder="选填" />
            </t-form-item>
          </div>
          <p
            v-if="counterpartyBankAutoFillHint"
            class="ext-bank-autofill-hint"
            role="status"
          >
            {{ counterpartyBankAutoFillHint }}
          </p>
          <p
            v-if="counterpartyAccountMismatch"
            class="ext-bank-mismatch-hint"
          >
            银行户名与下游合作单位名称不一致，请核对是否为指定收款账户
          </p>
        </div>

        <t-form-item label="合同主要内容与权利义务摘要" required-mark>
          <t-textarea
            v-model="summary"
            :autosize="{ minRows: 3, maxRows: 6 }"
            placeholder="请简述标的物/分包范围、工期、质量及关键权利义务"
          />
        </t-form-item>

        <t-form-item :label="isDirectPaymentContract(contractTypeKey) ? '付款条款摘要（选填）' : '付款及结算条款摘要（选填）'">
          <t-textarea
            v-model="paymentTermsSummary"
            :autosize="{ minRows: 2, maxRows: 4 }"
            :placeholder="isDirectPaymentContract(contractTypeKey)
              ? '例如：按合同约定的触发节点、比例或金额直接申请付款'
              : '例如：按月进度结算80%，竣工验收合格后付至95%，质保金5%'"
          />
        </t-form-item>

        <div
          v-if="applicationType === 'outside' && !isDirectPaymentContract(contractTypeKey)"
          class="ext-subsection"
        >
          <t-space align="center">
            <t-switch v-model="advanceAllowed" />
            <span>本表外合同允许合同约定预付款（需同步填写预付款上限与条件）</span>
          </t-space>
          <div v-if="advanceAllowed" class="ext-grid-2 ext-mt">
            <t-form-item label="预付款上限（元）" required-mark>
              <JgMoneyInput
                v-model="advanceLimitYuan"
                unit="yuan"
                required
                :disabled="loading || saving"
                placeholder="例如：50000.00"
                aria-label="预付款上限（元）"
              />
            </t-form-item>
            <t-form-item label="预付款约定摘要" required-mark>
              <t-input v-model="advanceTermsSummary" placeholder="例如：合同签订后3日内支付10%备料款" />
            </t-form-item>
          </div>
        </div>

        <div class="ext-subsection">
          <div class="ext-subsection-title">待审合同文档附件（送审必填，支持上传未签草稿 PDF / Word / Excel 表格 / 图片，可多份上传）</div>
          <JgFileUploader
            v-model="draftUploaderItems"
            variant="dropzone"
            multiple
            :accept="CONTRACT_DOCUMENT_WITH_OFFICE_ACCEPT"
            :validate-file="validateContractDocumentFile"
            :upload="handleUploadFilesChange"
            :disabled="saving || uploadingFile"
            :loading="uploadingFile"
            select-button-text="选择待审合同文档"
            hint="支持同时或分次上传合同正文与单独的工程量清单、单价表（PDF / Word / Excel / 图片），支持拖拽或粘贴自动上传；如 WPS 表格保存为 .et 格式，请先另存为 .xlsx 或 .xls 后上传。"
            preview-reason="在线预览表外/对上合同待审草稿文档"
            download-reason="查阅表外/对上合同待审草稿文档"
            @error="handleDraftUploaderError"
          />
        </div>

      </t-form>
    </t-card>
    </div>

    <template
      v-if="!submittedResult"
      #footer
    >
      <JgFormActionBar
        :missing-count="missingRequiredItems.length"
        :missing-items="missingRequiredItems"
        :amount-cents="actionBarAmountCents"
        :amount-text="amountNature === 'uncapped' ? '无固定总价' : undefined"
        amount-label="合同金额"
        cancel-label="取消"
        draft-label="保存草稿"
        :show-draft="true"
        primary-label="保存并提交审批"
        :busy="saving"
        :draft-loading="saving && !submittingForApproval"
        :primary-loading="saving && submittingForApproval"
        :disabled="loading || saving || uploadingFile || isSelfOperatedProject"
        @cancel="router.push('/合同工作台')"
        @save-draft="handleSave(false)"
        @submit="handleSave(true)"
      />
    </template>

    <t-dialog
      attach="body"
      v-model:visible="typeSwitchDialogVisible"
      header="确认切换合同签约分类"
      width="min(92vw, 480px)"
      :confirm-btn="{ content: '确认切换', theme: 'warning' }"
      cancel-btn="取消"
      :close-on-overlay-click="false"
      data-testid="ext-type-switch-dialog"
      @confirm="confirmApplicationTypeSwitch"
      @cancel="cancelApplicationTypeSwitch"
      @close="cancelApplicationTypeSwitch"
    >
      <p>
        切换签约分类将自动重新分配新前缀单号（BW ↔ DS，旧号作废留痕），并清空原分类专属的对方主体与付款/预付款字段，确认切换？
      </p>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="projectSwitchDialogVisible"
      header="确认切换所属项目"
      width="min(92vw, 480px)"
      :confirm-btn="{ content: '确认切换', theme: 'warning' }"
      cancel-btn="取消"
      :close-on-overlay-click="false"
      data-testid="ext-project-switch-dialog"
      @confirm="confirmProjectSwitch"
      @cancel="cancelProjectSwitch"
      @close="cancelProjectSwitch"
    >
      <p>
        切换所属项目将自动刷新甲方施工企业并重置原项目专属的我方参与公司选择，已上传待审合同文档将继续保留，确认切换？
      </p>
    </t-dialog>
  </JgActionPageShell>
</template>

<style scoped>
.ext-create-page {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}
.ext-create-page :deep(.jg-contract-type-picker) { width: 100%; }
.ext-alert {
  margin-bottom: var(--jg-space-md);
}
.ext-grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr));
  gap: var(--jg-space-md);
}
.ext-grid-3 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
  gap: var(--jg-space-md);
}
.ext-party-picker {
  margin-top: var(--jg-space-xs);
}
.ext-subsection {
  margin: var(--jg-space-md) 0;
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-panel);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}
.ext-subsection-title {
  font-weight: 600;
  margin-bottom: var(--jg-space-sm);
  color: var(--jg-color-text-primary);
}
.ext-bank-autofill-hint {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.ext-bank-mismatch-hint {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-warning);
  font-size: var(--jg-font-size-meta);
}
.ext-mt {
  margin-top: var(--jg-space-sm);
}
@media (max-width: 767px) {
  .ext-grid-2, .ext-grid-3 {
    grid-template-columns: minmax(0, 1fr);
  }

  .ext-create-page :deep(.t-radio-group--filled) {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    width: 100%;
    height: auto;
    gap: var(--jg-space-xs);
  }

  .ext-create-page :deep(.t-radio-group--filled .t-radio-group__bg-block) {
    display: none;
  }

  .ext-create-page :deep(.t-radio-group--filled .t-radio-button) {
    width: 100%;
    height: auto;
    min-height: var(--jg-layout-control-min-height);
    padding-block: var(--jg-space-xs);
    white-space: normal;
    line-height: var(--jg-line-height-body);
    justify-content: flex-start;
    text-align: left;
  }

  .ext-create-page :deep(.t-radio-group--filled .t-radio-button__label) {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .ext-create-page :deep(.t-radio-group--filled .t-radio-button.t-is-checked) {
    background: var(--jg-color-bg-panel);
    color: var(--jg-color-brand);
    border-radius: var(--jg-radius-control);
    box-shadow: var(--jg-shadow-segment-thumb);
  }
}
</style>
