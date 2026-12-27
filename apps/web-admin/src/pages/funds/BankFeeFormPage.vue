<script setup lang="ts">
import {
  BANK_FEE_CATEGORIES,
  BANK_FEE_CATEGORY_LABELS,
  BANK_FEE_COST_ATTRIBUTION_LABEL,
  bankFeeCentsToPlainYuan,
  chinaDateOnly,
  parseBankFeeAmountYuanToCents,
  type BankFeeCategory,
  type BankFeeOpeningTreatment
} from "@jiangkong/shared-domain";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import {
  fetchBankFeeDetail,
  fetchBankFeeOptions,
  registerBankFee,
  resubmitBankFee,
  updateBankFeeDraft,
  uploadBankFeeEvidenceFile,
  type BankFeeEvidenceFile,
  type BankFeeOptionsResponse,
  type BankFeeStatus
} from "../../api/bank-fee.api";
import { formatUnknownApiError } from "../../api/error-message";
import { fetchFundAccount } from "../../api/fund-account.api";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import { useAuthStore } from "../../auth/auth.store";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgSubmitResult from "../../components/JgSubmitResult.vue";
import { useServerFormDraft } from "../../composables/useServerFormDraft";
import { toastSuccess } from "../../lib/feedback-toast";
import { notifySaveDraftAndStartNextResult } from "../../lib/form-draft-next";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import {
  bankFeeAllocationTierLabel,
  buildManualInputsFromPlan,
  computeStandaloneBankFeePreview,
  eligibleManualBankFeeSources,
  formatBankFeeSourceBatchLabel
} from "./bank-fee.helpers";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";
import {
  extractDraftAttachmentMeta,
  formatBackfillOpeningTreatmentLabel,
  formatDraftAmountText,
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
const evidencePickerScope = `bank-fee:${crypto.randomUUID()}`;
const runAttachmentMutation = async (task: () => Promise<void>) => {
  await task();
};

const editId = computed(() => (typeof route.params.id === "string" ? route.params.id : null));
const isResubmit = computed(() => Boolean(editId.value));
const loading = ref(true);
const submitting = ref(false);
const uploading = ref(false);
const loadError = ref("");
const submitError = ref("");

const editRevision = ref(1);
const editCode = ref("");
const editStatus = ref<BankFeeStatus>("returned");
const editCanEditDraft = ref(false);
const editOpeningTreatment = ref<BankFeeOpeningTreatment>("included_in_opening");
const savingEntityDraft = ref(false);
const isEntityDraft = computed(() => isResubmit.value && editStatus.value === "draft");
const returnReasonBanner = ref("");
const options = ref<BankFeeOptionsResponse | null>(null);
const evidenceFile = ref<BankFeeEvidenceFile | null>(null);
const manualAdjustOpen = ref(false);
const manualAllocationInputs = reactive<Record<string, string>>({});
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
  categoryLabel: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);

const form = reactive({
  scopeKey: "",
  occurredOn: chinaDateOnly(),
  openingTreatment: "post_opening_deduct" as BankFeeOpeningTreatment,
  feeCategory: "account_management_fee" as BankFeeCategory,
  amountYuan: "",
  evidenceReference: "",
  note: "",
  confirmationPassword: "",
  idempotencyKey: crypto.randomUUID()
});

const initialFormState = ref("");
function serializeFormState(): string {
  return JSON.stringify({
    scopeKey: form.scopeKey,
    occurredOn: form.occurredOn,
    openingTreatment: form.openingTreatment,
    feeCategory: form.feeCategory,
    amountYuan: form.amountYuan,
    evidenceReference: form.evidenceReference,
    note: form.note,
    evidenceFileId: evidenceFile.value?.id ?? null
  });
}

const hasUnsavedChanges = computed(
  () =>
    isResubmit.value &&
    !loading.value &&
    Boolean(initialFormState.value) &&
    serializeFormState() !== initialFormState.value
);
const unsavedGuard = useUnsavedChangesGuard({ isDirty: hasUnsavedChanges });

const accountOptions = computed(() =>
  (options.value?.accounts ?? []).map((acc) => ({
    label: acc.currentRegistrationId
      ? `${acc.companyName}（最近核对 ${acc.anchorAsOfDate}）`
      : `${acc.companyName}（尚未建立期初余额）`,
    value: acc.scopeKey
  }))
);

const selectedAccountMeta = computed(
  () => options.value?.accounts.find((item) => item.scopeKey === form.scopeKey) ?? null
);

const accountMissingOpening = computed(
  () => Boolean(selectedAccountMeta.value && !selectedAccountMeta.value.currentRegistrationId)
);

const selectedAccount = computed<FundAccountOpeningContext | null>(() => {
  const acc = selectedAccountMeta.value;
  if (!acc || !acc.currentRegistrationId) return null;
  return {
    asOfDate: acc.anchorAsOfDate,
    balanceYuan: acc.currentBalanceKnown ? acc.currentBalanceYuan : null,
    pendingReview: acc.hasPendingCorrection,
    allowedOpeningTreatments: acc.governance.allowedOpeningTreatments,
    canRegisterPostOpening: acc.governance.canRegisterPostOpening,
    canRegisterHistorical: acc.governance.canRegisterHistorical,
    directConfirmForHistorical: acc.governance.directConfirmForHistorical,
    requiresPasswordForHistorical: acc.governance.requiresPasswordForHistorical
  };
});

const occurredOnRef = computed({
  get: () => form.occurredOn,
  set: (value: string) => {
    form.occurredOn = value;
  }
});

const openingTreatmentRef = computed({
  get: () => form.openingTreatment,
  set: (value: BankFeeOpeningTreatment) => {
    form.openingTreatment = value;
  }
});

const openingPolicy = useFundAccountOpeningTreatment({
  account: selectedAccount,
  receivedOn: occurredOnRef,
  openingTreatment: openingTreatmentRef,
  isResubmit,
  receiptLabel: "银行扣费",
  direction: "deduct"
});

const futureDateError = computed(() => {
  const trimmed = form.occurredOn?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) return "";
  const today = chinaDateOnly();
  return trimmed > today ? `扣费日期（${trimmed}）不能晚于今日（${today}）` : "";
});

const categoryOptions = computed(() =>
  options.value?.feeCategories?.length
    ? options.value.feeCategories
    : BANK_FEE_CATEGORIES.map((value) => ({
        value,
        label: BANK_FEE_CATEGORY_LABELS[value]
      }))
);

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!form.scopeKey) items.push("我方公司对公资金账户");
  if (!form.occurredOn) items.push("实际扣费日期");
  if (!form.feeCategory) items.push("费用类别");
  if (!form.amountYuan.trim()) items.push("银行扣费金额");
  if (!form.evidenceReference.trim()) items.push("银行扣费摘要 / 核对说明");
  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    items.push("本人当前密码二次确认");
  }
  return items;
});

const actionBarAmountText = computed(() =>
  form.amountYuan.trim() ? formatLedgerMoney(form.amountYuan.trim()) : undefined
);

const primaryActionLabel = computed(() =>
  isEntityDraft.value
    ? "重新提交复核"
    : isResubmit.value
      ? "保存修改并重提复核"
      : openingPolicy.willDirectConfirm.value
        ? "确认并登记银行扣费"
        : "提交财务主管复核"
);

function handleActionBarSaveDraft() {
  if (isEntityDraft.value) {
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

const costAttributionLabel = computed(
  () => options.value?.costAttributionLabel || BANK_FEE_COST_ATTRIBUTION_LABEL
);

const isPostOpeningDeduct = computed(
  () => !isResubmit.value && form.openingTreatment === "post_opening_deduct"
);

const sourceProjectNameById = computed(() => {
  const map = new Map<string, string | null>();
  for (const source of selectedAccountMeta.value?.sources ?? []) {
    map.set(source.id, source.projectName);
  }
  return map;
});

const eligibleManualSources = computed(() =>
  eligibleManualBankFeeSources(selectedAccountMeta.value)
);

const autoAllocationPreview = computed(() => {
  if (!isPostOpeningDeduct.value || accountMissingOpening.value) {
    return { plan: null, error: "" };
  }
  return computeStandaloneBankFeePreview({
    account: selectedAccountMeta.value,
    amountYuan: form.amountYuan,
    manualMode: false,
    manualInputs: {}
  });
});

const activeAllocationPreview = computed(() => {
  if (!isPostOpeningDeduct.value || accountMissingOpening.value) {
    return { plan: null, error: "" };
  }
  if (!manualAdjustOpen.value) {
    return autoAllocationPreview.value;
  }
  return computeStandaloneBankFeePreview({
    account: selectedAccountMeta.value,
    amountYuan: form.amountYuan,
    manualMode: true,
    manualInputs: manualAllocationInputs
  });
});

function clearManualInputs() {
  for (const key of Object.keys(manualAllocationInputs)) {
    delete manualAllocationInputs[key];
  }
}

function toggleManualAdjust() {
  if (!manualAdjustOpen.value) {
    clearManualInputs();
    if (autoAllocationPreview.value.plan) {
      Object.assign(
        manualAllocationInputs,
        buildManualInputsFromPlan(autoAllocationPreview.value.plan.allocations)
      );
    }
    manualAdjustOpen.value = true;
    return;
  }
  manualAdjustOpen.value = false;
  clearManualInputs();
}

function resetManualToAuto() {
  clearManualInputs();
  if (autoAllocationPreview.value.plan) {
    Object.assign(
      manualAllocationInputs,
      buildManualInputsFromPlan(autoAllocationPreview.value.plan.allocations)
    );
  }
}

watch(
  () => form.scopeKey,
  () => {
    if (applyingDraftState.value) return;
    manualAdjustOpen.value = false;
    clearManualInputs();
  }
);

watch(isPostOpeningDeduct, (deducting) => {
  if (applyingDraftState.value) return;
  if (!deducting) {
    manualAdjustOpen.value = false;
    clearManualInputs();
  }
});

const draftEnabled = computed(() => !isResubmit.value);
const formDraft = useServerFormDraft({
  formKey: "bank_fee",
  schemaVersion: 1,
  enabled: draftEnabled,
  autoRestoreFromRoute: false,
  isSubmitting: submitting,
  getSnapshot: () => {
    const companyName = selectedAccountMeta.value?.companyName ?? "";
    const categoryLabel =
      categoryOptions.value.find((item) => item.value === form.feeCategory)?.label ?? "";
    const titleBase = companyName ? `${companyName} · 银行扣费` : "银行扣费";
    const serializedManualAllocations: Record<string, string> = {};
    if (manualAdjustOpen.value) {
      for (const [batchId, raw] of Object.entries(manualAllocationInputs)) {
        if (typeof raw === "string" && raw.trim()) {
          serializedManualAllocations[batchId] = raw;
        }
      }
    }
    return {
      title: categoryLabel ? `${titleBase}（${categoryLabel}）` : titleBase,
      amountText: formatDraftAmountText(form.amountYuan),
      scopeKey: form.scopeKey || null,
      payload: {
        scopeKey: form.scopeKey,
        occurredOn: form.occurredOn,
        openingTreatment: form.openingTreatment,
        feeCategory: form.feeCategory,
        amountYuan: form.amountYuan,
        evidenceReference: form.evidenceReference,
        note: form.note,
        manualAdjustOpen: manualAdjustOpen.value,
        manualAllocationInputs: serializedManualAllocations,
        savedOpeningTreatment: form.openingTreatment,
        savedAnchorAsOfDate: selectedAccountMeta.value?.anchorAsOfDate ?? null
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
      const accounts = options.value?.accounts ?? [];
      const savedScopeKey = readDraftString(data, "scopeKey");
      if (savedScopeKey) {
        if (accounts.some((acc) => acc.scopeKey === savedScopeKey)) {
          form.scopeKey = savedScopeKey;
        } else {
          form.scopeKey = "";
          warnings.push("原草稿所选公司对公户已失效或不在当前可用列表，请重新选择账户");
        }
      } else {
        form.scopeKey = "";
      }

      const savedCategory = readDraftString(data, "feeCategory", "account_management_fee");
      if (categoryOptions.value.some((item) => item.value === savedCategory)) {
        form.feeCategory = savedCategory as BankFeeCategory;
      } else {
        form.feeCategory = "account_management_fee";
        warnings.push("原草稿所选银行扣费类别已调整，请重新确认费用类别");
      }

      form.occurredOn = readDraftString(data, "occurredOn", chinaDateOnly());
      form.amountYuan = readDraftString(data, "amountYuan");
      form.evidenceReference = readDraftString(data, "evidenceReference");
      form.note = readDraftString(data, "note");
      form.confirmationPassword = "";
      evidenceFile.value = extractDraftAttachmentMeta(draft.attachments, "evidence");

      const savedTreatment = readDraftString(
        data,
        "savedOpeningTreatment",
        readDraftString(data, "openingTreatment", "post_opening_deduct")
      );
      if (savedTreatment === "included_in_opening" || savedTreatment === "post_opening_deduct") {
        form.openingTreatment = savedTreatment;
      }

      clearManualInputs();
      const savedManualOpen = readDraftBoolean(data, "manualAdjustOpen", false);
      const rawManualInputs = data.manualAllocationInputs;
      if (
        savedManualOpen &&
        form.openingTreatment === "post_opening_deduct" &&
        rawManualInputs &&
        typeof rawManualInputs === "object" &&
        !Array.isArray(rawManualInputs)
      ) {
        manualAdjustOpen.value = true;
        const eligibleIds = new Set(eligibleManualSources.value.map((source) => source.id));
        let droppedCount = 0;
        for (const [batchId, rawVal] of Object.entries(rawManualInputs as Record<string, unknown>)) {
          if (typeof rawVal !== "string" || !rawVal.trim()) continue;
          if (eligibleIds.has(batchId)) {
            manualAllocationInputs[batchId] = rawVal;
          } else {
            droppedCount += 1;
          }
        }
        if (droppedCount > 0) {
          warnings.push("原草稿中部分手工微调资金来源批次已失效或余额变动，请重新核对分摊");
        }
      } else {
        manualAdjustOpen.value = false;
      }

      await nextTick();

      const currentAsOfDate = selectedAccountMeta.value?.anchorAsOfDate ?? null;
      const savedAnchorAsOfDate = readDraftString(data, "savedAnchorAsOfDate");
      if (
        (savedTreatment === "included_in_opening" || savedTreatment === "post_opening_deduct") &&
        form.openingTreatment !== savedTreatment
      ) {
        warnings.push(
          `原草稿保存时的余额口径为「${formatBackfillOpeningTreatmentLabel(savedTreatment)}」，因账户最近余额核对日（${currentAsOfDate ?? "未登记"}）推进或权限变化，已自动调整为「${formatBackfillOpeningTreatmentLabel(form.openingTreatment)}」，请核对后再提交`
        );
      } else if (savedAnchorAsOfDate && currentAsOfDate && savedAnchorAsOfDate !== currentAsOfDate) {
        warnings.push(
          `扣费对公户最近余额核对日已由 ${savedAnchorAsOfDate} 更新为 ${currentAsOfDate}，请复核扣费日期与余额口径`
        );
      }
      if (futureDateError.value) {
        warnings.push(futureDateError.value);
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
  applyingDraftState.value = true;
  try {
    const preservedScopeKey = form.scopeKey;
    let refreshError = "";
    try {
      options.value = await fetchBankFeeOptions();
    } catch (failure) {
      refreshError = formatUnknownApiError(failure, "刷新最新账户选项失败，请重试");
    }
    const accounts = options.value?.accounts ?? [];
    if (preservedScopeKey && accounts.some((acc) => acc.scopeKey === preservedScopeKey)) {
      form.scopeKey = preservedScopeKey;
    } else if (accounts.length === 1) {
      form.scopeKey = accounts[0]!.scopeKey;
    } else {
      form.scopeKey = "";
    }
    form.occurredOn = chinaDateOnly();
    form.openingTreatment = selectedAccount.value?.allowedOpeningTreatments?.includes("post_opening_deduct")
      ? "post_opening_deduct"
      : "included_in_opening";
    form.feeCategory = "account_management_fee";
    form.amountYuan = "";
    form.evidenceReference = "";
    form.note = "";
    form.confirmationPassword = "";
    form.idempotencyKey = crypto.randomUUID();
    manualAdjustOpen.value = false;
    clearManualInputs();
    evidenceFile.value = null;
    stagedEvidenceFiles.value = [];
    draftRecheckWarnings.value = [];
    submitError.value = refreshError;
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

async function uploadBankFeeEvidenceWithCapability(
  scopeKey: string,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchFundAccount(scopeKey);
  const operationAllowed = capability.canRegisterBankFee;
  if (!operationAllowed) throw new Error("当前岗位无权上传银行扣费凭证");
  return uploadBankFeeEvidenceFile(file, idempotencyKey);
}

async function registerBankFeeWithCapability(
  payload: Parameters<typeof registerBankFee>[0]
) {
  const capability = await fetchFundAccount(payload.scopeKey);
  const operationAllowed = capability.canRegisterBankFee;
  if (!operationAllowed) throw new Error("当前岗位无权办理该账户银行扣费登记");
  return registerBankFee(payload);
}

async function updateBankFeeDraftWithCapability(
  id: string,
  payload: Parameters<typeof updateBankFeeDraft>[1]
) {
  const capability = await fetchBankFeeDetail(id);
  const operationAllowed = capability.availableActions.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许编辑草稿");
  return updateBankFeeDraft(id, payload);
}

async function resubmitBankFeeWithCapability(
  id: string,
  payload: Parameters<typeof resubmitBankFee>[1]
) {
  const capability = await fetchBankFeeDetail(id);
  const operationAllowed = capability.availableActions.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许修改重提");
  return resubmitBankFee(id, payload);
}

async function onEvidenceFilesChange(files: UploadFile[]) {
  stagedEvidenceFiles.value = files;
  const latest = files[files.length - 1];
  const raw = latest?.raw as (File & { uploadRequestKey?: string }) | undefined;
  if (!(raw instanceof File)) return;
  const requestKey = raw.uploadRequestKey;
  if (!form.scopeKey) {
    submitError.value = "请先选择扣费公司对公户后再上传凭证附件";
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    return;
  }
  uploading.value = true;
  submitError.value = "";
  try {
    evidenceFile.value = await uploadBankFeeEvidenceWithCapability(
      form.scopeKey,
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

const governanceNotice = computed(() => {
  if (isEntityDraft.value) {
    return "当前处于草稿编辑状态，可先点击「保存草稿」暂存修改，或点击「重新提交复核」提交财务主管复核。";
  }
  if (isResubmit.value) {
    return "修改重提后将重新提交财务主管复核（核对日前历史补录，不动当前账户余额）。";
  }
  if (form.openingTreatment === "post_opening_deduct") {
    return "核对日后实扣按规则免复核一步生效（无金额阈值），提交后立即扣减所选公司对公户余额。";
  }
  if (openingPolicy.willDirectConfirm.value) {
    return "财务主管办理核对日前历史补录，输入本人当前密码二次确认后一步生效（不动当前账户余额）。";
  }
  return "核对日前历史补录提交后将进入待财务主管复核（不动当前账户余额），退回后可修改重提或作废放弃。";
});

async function saveEntityDraft() {
  if (!isEntityDraft.value || !editId.value) return;
  submitError.value = "";
  if (!selectedAccountMeta.value) {
    submitError.value = "请选择我方公司对公资金账户";
    return;
  }
  if (accountMissingOpening.value) {
    submitError.value = "所选公司对公户尚未建立期初余额，请先完成期初余额登记后再办理银行扣费";
    return;
  }
  if (futureDateError.value) {
    submitError.value = futureDateError.value;
    return;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return;
  }
  if (!form.feeCategory) {
    submitError.value = "请选择银行扣费费用类别";
    return;
  }

  let amountCents: bigint;
  try {
    amountCents = parseBankFeeAmountYuanToCents(form.amountYuan, "银行扣费金额");
  } catch (failure) {
    submitError.value =
      failure instanceof Error ? failure.message : "请填写正数银行扣费金额（元），最多保留两位小数";
    return;
  }

  if (!form.occurredOn) {
    submitError.value = "请选择实际扣费日期";
    return;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写银行扣费摘要或核对说明";
    return;
  }

  savingEntityDraft.value = true;
  try {
    const normalizedYuan = bankFeeCentsToPlainYuan(amountCents);
    const manualAllocationsPayload =
      editOpeningTreatment.value === "post_opening_deduct" && manualAdjustOpen.value
        ? Object.entries(manualAllocationInputs)
            .filter(([, raw]) => typeof raw === "string" && raw.trim() && Number(raw) > 0)
            .map(([sourceBatchId, amountYuan]) => ({ sourceBatchId, amountYuan: amountYuan.trim() }))
        : undefined;

    const updated = await updateBankFeeDraftWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      scopeKey: form.scopeKey,
      openingTreatment: editOpeningTreatment.value,
      feeCategory: form.feeCategory,
      amountYuan: normalizedYuan,
      occurredOn: form.occurredOn,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null,
      ...(manualAllocationsPayload && manualAllocationsPayload.length > 0
        ? { feeSourceAllocations: manualAllocationsPayload }
        : {})
    });
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    editCanEditDraft.value = Boolean(updated.availableActions?.canEditDraft);
    initialFormState.value = serializeFormState();
    broadcastWorkItemsMutated(auth.user?.id, `/bank-fees/${updated.id}/draft`);
    toastSuccess("草稿已保存");
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "草稿保存失败，请核对后重试");
  } finally {
    savingEntityDraft.value = false;
  }
}

async function submit() {
  submitError.value = "";
  if (!selectedAccountMeta.value) {
    submitError.value = "请选择我方公司对公资金账户";
    return;
  }
  if (accountMissingOpening.value) {
    submitError.value = "所选公司对公户尚未建立期初余额，请先完成期初余额登记后再办理银行扣费";
    return;
  }
  if (futureDateError.value) {
    submitError.value = futureDateError.value;
    return;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return;
  }
  if (!form.feeCategory) {
    submitError.value = "请选择银行扣费费用类别";
    return;
  }

  let amountCents: bigint;
  try {
    amountCents = parseBankFeeAmountYuanToCents(form.amountYuan, "银行扣费金额");
  } catch (failure) {
    submitError.value =
      failure instanceof Error ? failure.message : "请填写正数银行扣费金额（元），最多保留两位小数";
    return;
  }

  if (!form.occurredOn) {
    submitError.value = "请选择实际扣费日期";
    return;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写银行扣费摘要或核对说明";
    return;
  }
  if (isPostOpeningDeduct.value && activeAllocationPreview.value.error) {
    submitError.value = activeAllocationPreview.value.error;
    return;
  }
  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    submitError.value = "该笔历史补录将一步生效，请输入本人当前密码二次确认";
    return;
  }

  submitting.value = true;
  try {
    const normalizedYuan = bankFeeCentsToPlainYuan(amountCents);
    if (isResubmit.value && editId.value) {
      const manualAllocationsPayload =
        editOpeningTreatment.value === "post_opening_deduct" && manualAdjustOpen.value
          ? Object.entries(manualAllocationInputs)
              .filter(([, raw]) => typeof raw === "string" && raw.trim() && Number(raw) > 0)
              .map(([sourceBatchId, amountYuan]) => ({ sourceBatchId, amountYuan: amountYuan.trim() }))
          : undefined;
      const updated = await resubmitBankFeeWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        scopeKey: form.scopeKey,
        openingTreatment: editOpeningTreatment.value,
        feeCategory: form.feeCategory,
        amountYuan: normalizedYuan,
        occurredOn: form.occurredOn,
        evidenceReference: form.evidenceReference.trim(),
        evidenceFileId: evidenceFile.value?.id ?? null,
        note: form.note.trim() || null,
        ...(manualAllocationsPayload && manualAllocationsPayload.length > 0
          ? { feeSourceAllocations: manualAllocationsPayload }
          : {})
      });
      unsavedGuard.markSubmitted();
      broadcastWorkItemsMutated(auth.user?.id, `/bank-fees/${updated.id}/resubmit`);
      toastSuccess("已修改并重新提交财务主管复核");
      const categoryLabel =
        categoryOptions.value.find((item) => item.value === form.feeCategory)?.label ?? "银行扣费";
      submittedResult.value = {
        code: updated.code,
        statusLabel: "待财务复核",
        statusTone: "primary",
        title: "银行扣费已重新提交复核",
        subtitle: "已提交财务主管复核，审核确认后将按核对口径生效入账；您可在详情页跟进复核进度。",
        amountText: formatLedgerMoney(normalizedYuan),
        scopeLabel: selectedAccountMeta.value?.companyName ?? "",
        categoryLabel,
        approvalRoute: ["修改重提", "财务主管复核确认"],
        smsTimingHint: "本单据已进入待财务主管复核队列，财务主管可在资金账户台账办理复核；可点击下方「查看单据详情」查阅。",
        detailPath: `/资金账户/银行扣费/${encodeURIComponent(updated.id)}`
      };
      return;
    }

    const manualAllocationsPayload =
      isPostOpeningDeduct.value && manualAdjustOpen.value && activeAllocationPreview.value.plan
        ? activeAllocationPreview.value.plan.allocations.map((line) => ({
            sourceBatchId: line.sourceBatchId,
            amountYuan: line.amountYuan
          }))
        : undefined;

    const created = await registerBankFeeWithCapability({
      scopeKey: form.scopeKey,
      expectedRegistrationId: isPostOpeningDeduct.value
        ? selectedAccountMeta.value.currentRegistrationId
        : null,
      openingTreatment: form.openingTreatment,
      idempotencyKey: form.idempotencyKey,
      feeCategory: form.feeCategory,
      amountYuan: normalizedYuan,
      occurredOn: form.occurredOn,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null,
      ...(manualAllocationsPayload ? { feeSourceAllocations: manualAllocationsPayload } : {}),
      ...(openingPolicy.requiresPasswordForCreate.value
        ? { confirmationPassword: form.confirmationPassword }
        : {})
    });
    form.confirmationPassword = "";
    await formDraft.consumeDraft();
    unsavedGuard.markSubmitted();
    const isPending = created.status === "pending_review";
    const categoryLabel =
      categoryOptions.value.find((item) => item.value === form.feeCategory)?.label ?? "银行扣费";
    toastSuccess(
      isPending
        ? "历史银行扣费已提交财务主管复核（不动余额）"
        : created.openingTreatment === "included_in_opening"
          ? "历史银行扣费已确认生效（不动余额）"
          : "银行扣费已生效，对公户余额与资金明细账已同步更新"
    );
    submittedResult.value = {
      code: created.code,
      statusLabel: isPending ? "待财务复核" : "已生效",
      statusTone: isPending ? "primary" : "success",
      title: isPending
        ? "历史银行扣费已提交复核"
        : "银行扣费已登记生效",
      subtitle: isPending
        ? "历史银行扣费已提交财务主管复核（不动余额），复核确认后正式入账归档。"
        : created.openingTreatment === "included_in_opening"
          ? "历史银行扣费已确认生效（不动当前账户余额），归属公司财务费用。"
          : "银行扣费已直接生效，对公户余额与资金明细账已同步更新。",
      amountText: formatLedgerMoney(normalizedYuan),
      scopeLabel: selectedAccountMeta.value?.companyName ?? "",
      categoryLabel,
      approvalRoute: isPending ? ["制单提交", "财务主管复核确认"] : [],
      smsTimingHint: isPending
        ? "本单据已进入待财务主管复核队列，财务主管可在资金账户台账办理复核；可点击下方「查看单据详情」跟进进度。"
        : "本单据已直接生效入账，无需等待审批短信通知；可点击下方「查看单据详情」查阅归档凭证。",
      detailPath: `/资金账户/银行扣费/${encodeURIComponent(created.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "银行扣费提交失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}

async function initPage() {
  loading.value = true;
  loadError.value = "";
  try {
    options.value = await fetchBankFeeOptions();
    if (editId.value) {
      const detail = await fetchBankFeeDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      editStatus.value = detail.status;
      editCanEditDraft.value = Boolean(detail.availableActions?.canEditDraft);
      editOpeningTreatment.value = detail.openingTreatment;
      returnReasonBanner.value = detail.returnReason ?? "";
      form.scopeKey = detail.scopeKey;
      form.occurredOn = detail.occurredOn;
      form.openingTreatment = detail.openingTreatment;
      form.feeCategory = detail.feeCategory;
      form.amountYuan = detail.amountYuan;
      form.evidenceReference = detail.evidenceReference;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
      if (detail.openingTreatment === "post_opening_deduct" && detail.sourceAllocations?.length) {
        clearManualInputs();
        for (const alloc of detail.sourceAllocations) {
          manualAllocationInputs[alloc.sourceBatchId] = alloc.amountYuan;
        }
        manualAdjustOpen.value = true;
      }
    } else {
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        const accounts = options.value.accounts;
        const queryScope = typeof route.query.account === "string" ? route.query.account : "";
        if (accounts.some((acc) => acc.scopeKey === queryScope)) {
          form.scopeKey = queryScope;
        } else if (accounts.length === 1) {
          form.scopeKey = accounts[0]!.scopeKey;
        }
        formDraft.markBaseline();
      }
    }
    initialFormState.value = serializeFormState();
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "银行扣费登记选项读取失败，请刷新重试");
  } finally {
    loading.value = false;
  }
}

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
    :title="isEntityDraft ? '编辑银行扣费草稿' : isResubmit ? '修改并重新提交银行扣费' : '登记银行扣费'"
    subtitle="用于记录启用中公司对公户的账户管理月费、网银/U盾年费、短信服务费、电子回单费、转账手续费补录及其他银行直接扣费（不含公共现金）。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? submittedResult.statusLabel : ''"
    :status-tone="submittedResult ? submittedResult.statusTone : 'default'"
    back-to="/资金账户"
    back-label="返回资金账户"
    :busy="submitting || savingEntityDraft"
    :sticky-footer="!submittedResult && !loading && !loadError"
  >
    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-text="submittedResult.amountText"
      amount-label="银行扣费金额"
      :business-type-label="submittedResult.categoryLabel"
      :scope-label="submittedResult.scopeLabel"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续登记"
      :show-create-another="!isResubmit"
      secondary-action-label="返回资金账户"
      secondary-action-to="/资金账户"
      @create-another="handleCreateAnother"
    />

    <template v-else>
    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    />
    <t-alert
      v-if="isEntityDraft"
      theme="info"
      title="当前处于草稿编辑状态"
      message="您可随时点击「保存草稿」暂存本次修改，或确认无误后点击「重新提交复核」提交财务主管复核。"
    />
    <t-alert
      v-if="isResubmit && !isEntityDraft && returnReasonBanner"
      theme="warning"
      :title="`财务主管退回原因：${returnReasonBanner}`"
      message="退回单仅支持按「核对日前已含期初（不重复扣余额）」修改重提；若实为核对日后实扣，请返回详情页先点「作废放弃」再新建实时扣费单。"
    />

    <div
      v-if="!loading && !loadError"
      class="bank-fee-form"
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
        title="草稿恢复后已按最新账户核对日复检，请确认后再提交"
        :message="draftRecheckWarnings.join('；')"
      />
      <t-alert
        v-if="!accountOptions.length"
        theme="warning"
        message="当前暂无已完成期初余额核验的启用公司对公资金账户，请先在「资金账户 → 各公司资金」完成对应公司对公户的期初余额登记与核验后再登记银行扣费（公共现金账户不支持登记银行扣费）。"
      />

      <t-card
        title="一、扣费对公账户与核对基准日口径"
        :bordered="true"
      >
        <div class="bank-fee-form__grid">
          <div class="bank-fee-form__field">
            <label>我方公司对公资金账户（必填，不含公共现金）</label>
            <t-select
              v-model="form.scopeKey"
              :options="accountOptions"
              placeholder="请选择启用中的我方公司对公户"
              :disabled="submitting"
            />
          </div>

          <div class="bank-fee-form__field">
            <label>实际扣费日期（必填，不可晚于今日）</label>
            <t-date-picker
              v-model="form.occurredOn"
              value-type="YYYY-MM-DD"
              :disabled="submitting"
            />
          </div>
        </div>

        <div
          v-if="selectedAccountMeta"
          class="bank-fee-form__anchor-bar"
        >
          <span>
            最近余额核对日：
            <strong class="jg-mono-code">{{ selectedAccountMeta.anchorAsOfDate }}</strong>
          </span>
          <span>
            当前登记余额：
            <strong class="jg-money">{{ formatLedgerMoney(selectedAccountMeta.currentBalanceYuan) }}</strong>
          </span>
          <span>
            当前可用余额：
            <strong class="jg-money">{{ formatLedgerMoney(selectedAccountMeta.availableBalanceYuan) }}</strong>
          </span>
        </div>

        <t-alert
          v-if="accountMissingOpening"
          theme="error"
          message="该对公户尚未建立期初余额，请先前往资金账户完成期初余额登记后再办理银行扣费。"
        />

        <div
          v-if="!accountMissingOpening"
          class="bank-fee-form__field"
        >
          <label>余额口径（按账户最近余额核对日系统自动核对锁定）</label>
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
            class="bank-fee-form__hint"
          >
            {{ openingPolicy.postOpeningDisabledReason.value }}
          </p>
          <p
            v-if="
              openingPolicy.includedInOpeningDisabledReason.value &&
                openingPolicy.includedInOpeningDisabledReason.value !== openingPolicy.postOpeningDisabledReason.value
            "
            class="bank-fee-form__hint"
          >
            {{ openingPolicy.includedInOpeningDisabledReason.value }}
          </p>
        </div>

        <t-alert
          v-if="futureDateError"
          theme="error"
          :message="futureDateError"
        />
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
        <t-alert
          v-if="selectedAccountMeta && !accountMissingOpening"
          theme="info"
          :message="governanceNotice"
        />
      </t-card>

      <t-card
        title="二、扣费类别、金额与归属"
        :bordered="true"
      >
        <div class="bank-fee-form__grid">
          <div class="bank-fee-form__field">
            <label>费用类别（必填）</label>
            <t-select
              v-model="form.feeCategory"
              :options="categoryOptions"
              placeholder="请选择银行扣费类别"
              :disabled="submitting"
            />
          </div>

          <div class="bank-fee-form__field">
            <label>银行扣费金额（必填，最多两位小数）</label>
            <JgMoneyInput
              v-model="form.amountYuan"
              unit="yuan"
              :max-decimals="2"
              required
              placeholder="例如 50.00"
              :disabled="submitting"
            />
          </div>
        </div>

        <div class="bank-fee-form__attribution">
          <JgStatusTag
            :label="costAttributionLabel"
            tone="primary"
            :dot="false"
          />
          <span class="bank-fee-form__hint">
            银行扣费统一归属公司财务费用，绝不摊进任何具体项目成本，无需董事长/总经理事前审批。
          </span>
        </div>
      </t-card>

      <t-card
        v-if="isPostOpeningDeduct && selectedAccountMeta && !accountMissingOpening"
        title="三、资金来源批次自动扣减预览"
        :bordered="true"
      >
        <div class="bank-fee-form__alloc-head">
          <p class="bank-fee-form__hint">
            系统按 ① 公司日常 → ② 统筹待归属 → ③ 其余可用余额充足批次 自动扣减，保障账户余额与来源批次守恒；即使扣自项目款批次，也仅扣减账户资金池，绝不摊进该项目经营成本。
          </p>
          <div class="bank-fee-form__alloc-controls">
            <t-button
              v-if="manualAdjustOpen"
              variant="text"
              size="small"
              :disabled="submitting"
              @click="resetManualToAuto"
            >
              按自动方案重填
            </t-button>
            <t-button
              variant="outline"
              size="small"
              :disabled="submitting || !eligibleManualSources.length"
              @click="toggleManualAdjust"
            >
              {{ manualAdjustOpen ? '收起并恢复自动分配' : '展开手工微调分摊' }}
            </t-button>
          </div>
        </div>

        <t-alert
          v-if="activeAllocationPreview.error"
          theme="error"
          :message="activeAllocationPreview.error"
        />

        <div
          v-if="!manualAdjustOpen && activeAllocationPreview.plan"
          class="bank-fee-form__plan-list"
        >
          <div
            v-for="item in activeAllocationPreview.plan.allocations"
            :key="item.sourceBatchId"
            class="bank-fee-form__plan-row"
          >
            <div class="bank-fee-form__plan-main">
              <strong>
                {{
                  formatBankFeeSourceBatchLabel({
                    sourceStatus: item.sourceStatus,
                    sourceName: item.sourceName,
                    projectStatus: item.projectStatus,
                    projectName: sourceProjectNameById.get(item.sourceBatchId) ?? null
                  })
                }}
              </strong>
              <JgStatusTag
                :label="bankFeeAllocationTierLabel(item.tier)"
                tone="default"
                :dot="false"
              />
            </div>
            <div class="bank-fee-form__plan-amounts">
              <span>本次扣减：<strong class="jg-money">{{ formatLedgerMoney(item.amountYuan) }}</strong></span>
              <span class="bank-fee-form__hint">
                扣后该批次剩余 {{ formatLedgerMoney(item.remainingAfterYuan) }}
              </span>
            </div>
          </div>
          <div class="bank-fee-form__plan-summary">
            <span>扣费后预计账户可用余额：</span>
            <strong class="jg-money">
              {{ formatLedgerMoney(activeAllocationPreview.plan.remainingAccountBalanceYuan) }}
            </strong>
          </div>
        </div>

        <p
          v-else-if="!manualAdjustOpen && !activeAllocationPreview.error"
          class="bank-fee-form__hint"
        >
          填写银行扣费金额后，将自动展示本次扣减的资金来源批次预览。
        </p>

        <div
          v-if="manualAdjustOpen"
          class="bank-fee-form__manual-list"
        >
          <div
            v-for="source in eligibleManualSources"
            :key="source.id"
            class="bank-fee-form__manual-row"
          >
            <div class="bank-fee-form__manual-meta">
              <strong>{{ formatBankFeeSourceBatchLabel(source) }}</strong>
              <span class="bank-fee-form__hint">
                当前可用 {{ formatLedgerMoney(source.availableYuan) }}
              </span>
            </div>
            <div class="bank-fee-form__manual-input">
              <JgMoneyInput
                :model-value="manualAllocationInputs[source.id] ?? ''"
                unit="yuan"
                :max-decimals="2"
                align="right"
                :show-rmb-hint="false"
                placeholder="0.00"
                :disabled="submitting"
                @update:model-value="manualAllocationInputs[source.id] = $event"
              />
            </div>
          </div>
          <div
            v-if="activeAllocationPreview.plan"
            class="bank-fee-form__plan-summary"
          >
            <span>手工分摊校验通过，扣费后预计账户可用余额：</span>
            <strong class="jg-money">
              {{ formatLedgerMoney(activeAllocationPreview.plan.remainingAccountBalanceYuan) }}
            </strong>
          </div>
        </div>
      </t-card>

      <t-card
        :title="isPostOpeningDeduct && selectedAccountMeta && !accountMissingOpening ? '四、扣费说明、选填凭证与确认' : '三、扣费说明、选填凭证与确认'"
        :bordered="true"
      >
        <div class="bank-fee-form__field">
          <label>银行扣费摘要 / 核对说明（必填）</label>
          <t-textarea
            v-model="form.evidenceReference"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="请写明银行流水摘要、电子回单号或扣费周期（例如：2026年12月基本户账户管理月费）"
            :disabled="submitting"
          />
        </div>

        <div class="bank-fee-form__field">
          <label>银行回单 / 凭证附件（可选，图片或 PDF）</label>
          <DurableFilePicker
            ref="evidencePickerRef"
            :model-value="stagedEvidenceFiles"
            :owner="auth.user?.id || 'bank-fee'"
            :scope="evidencePickerScope"
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            :limit-bytes="20 * 1024 * 1024"
            :disabled="uploading || submitting"
            :run-mutation="runAttachmentMutation"
            @update:model-value="onEvidenceFilesChange"
          />
          <div
            v-if="evidenceFile"
            class="bank-fee-form__upload-row"
          >
            <span class="bank-fee-form__file-name">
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

        <div class="bank-fee-form__field">
          <label>备注说明（可选）</label>
          <t-textarea
            v-model="form.note"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可补充银行扣费原因或核对备注"
            :disabled="submitting"
          />
        </div>

        <div
          v-if="openingPolicy.requiresPasswordForCreate.value"
          class="bank-fee-form__field"
        >
          <label>本人当前密码二次确认（核对日前历史补录一步生效必填，绝不缓存在本地）</label>
          <t-input
            v-model="form.confirmationPassword"
            type="password"
            autocomplete="off"
            placeholder="请输入本人登录密码以一步确认历史银行扣费补录"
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
        amount-label="扣费金额"
        cancel-label="取消返回"
        draft-label="保存草稿"
        :show-draft="!isResubmit || (isEntityDraft && editCanEditDraft)"
        :primary-label="primaryActionLabel"
        :busy="submitting || savingEntityDraft"
        :draft-loading="isEntityDraft ? savingEntityDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="uploading || savingEntityDraft || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="uploading || savingEntityDraft || accountMissingOpening || !accountOptions.length"
        @cancel="router.push('/资金账户')"
        @save-draft="handleActionBarSaveDraft"
        @submit="submit"
      />
    </template>
  </JgActionPageShell>
</template>

<style scoped>
.bank-fee-form {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.bank-fee-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
}

.bank-fee-form__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-md);
}

.bank-fee-form__field label {
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.bank-fee-form__anchor-bar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-sm) var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.bank-fee-form__attribution {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.bank-fee-form__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.bank-fee-form__alloc-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  margin-bottom: var(--jg-space-md);
}

.bank-fee-form__alloc-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.bank-fee-form__plan-list,
.bank-fee-form__manual-list {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-sm);
}

.bank-fee-form__plan-row,
.bank-fee-form__manual-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.bank-fee-form__plan-main,
.bank-fee-form__manual-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.bank-fee-form__plan-amounts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
}

.bank-fee-form__manual-input {
  width: var(--jg-table-col-money);
}

.bank-fee-form__plan-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-xs);
  padding-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.bank-fee-form__upload-row {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-xs);
}

.bank-fee-form__file-name {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-primary);
}

:deep(.t-date-picker) {
  width: 100%;
}
</style>
