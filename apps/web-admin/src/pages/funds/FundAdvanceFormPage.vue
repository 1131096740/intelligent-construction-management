<script setup lang="ts">
import { chinaDateOnly, normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { toastSuccess } from "../../lib/feedback-toast";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import { useAuthStore } from "../../auth/auth.store";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import { fetchFundAccount } from "../../api/fund-account.api";
import {
  fetchFundAdvanceContributorOptions,
  fetchFundAdvanceDetail,
  registerFundAdvance,
  resubmitFundAdvance,
  updateFundAdvanceDraft,
  uploadFundAdvanceEvidence,
  type FundAdvanceContributorKind,
  type FundAdvanceContributorOptions,
  type FundReceiptEvidenceFile,
  type FundReceiptOpeningTreatment,
  type FundReceiptStatus
} from "../../api/fund-account-advance.api";
import { formatUnknownApiError } from "../../api/error-message";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgSubmitResult from "../../components/JgSubmitResult.vue";
import { useServerFormDraft } from "../../composables/useServerFormDraft";
import { notifySaveDraftAndStartNextResult } from "../../lib/form-draft-next";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";
import {
  extractDraftAttachmentMeta,
  formatDraftAmountText,
  formatReceiptOpeningTreatmentLabel,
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
const evidencePickerScope = `fund-advance:${crypto.randomUUID()}`;
const runAttachmentMutation = async (task: () => Promise<void>) => { await task(); };

const editId = computed(() => (typeof route.params.id === "string" ? route.params.id : null));
const isResubmit = computed(() => Boolean(editId.value));
const editStatus = ref<FundReceiptStatus | null>(null);
const isDraftEntityEdit = computed(() => isResubmit.value && editStatus.value === "draft");
const loading = ref(true);
const submitting = ref(false);
const savingEntityDraft = ref(false);
const uploading = ref(false);
const loadError = ref("");
const submitError = ref("");

const editRevision = ref(1);
const editCode = ref("");
const returnReasonBanner = ref("");
const options = ref<FundAdvanceContributorOptions | null>(null);
const evidenceFile = ref<FundReceiptEvidenceFile | null>(null);
const draftRecheckWarnings = ref<string[]>([]);
const submittedResult = ref<{
  code: string;
  statusLabel: string;
  statusTone: "success" | "primary";
  title: string;
  subtitle: string;
  amountText: string;
  scopeLabel: string;
  contributorLabel: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);

const form = reactive({
  scopeKey: "",
  receivedOn: chinaDateOnly(),
  openingTreatment: "post_opening_add" as FundReceiptOpeningTreatment,
  contributorKind: "" as FundAdvanceContributorKind | "",
  contributorId: "",
  contributorName: "",
  projectId: "",
  amountYuan: "",
  evidenceReference: "",
  note: "",
  confirmationPassword: "",
  idempotencyKey: crypto.randomUUID()
});

const initialFormSnapshot = ref("");
function serializeFormSnapshot(): string {
  return JSON.stringify({
    scopeKey: form.scopeKey,
    receivedOn: form.receivedOn,
    openingTreatment: form.openingTreatment,
    contributorKind: form.contributorKind,
    contributorId: form.contributorId,
    contributorName: form.contributorName,
    projectId: form.projectId,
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
    Boolean(initialFormSnapshot.value) &&
    serializeFormSnapshot() !== initialFormSnapshot.value
);
const unsavedGuard = useUnsavedChangesGuard({ isDirty: hasUnsavedChanges });

const accountOptions = computed(() =>
  (options.value?.accounts ?? []).map(acc => ({
    label: `${acc.name}（最近核对 ${acc.asOfDate}）`,
    value: acc.scopeKey
  }))
);

const selectedAccount = computed<FundAccountOpeningContext | null>(() => {
  const found = options.value?.accounts?.find(item => item.scopeKey === form.scopeKey);
  if (!found) return null;
  return {
    asOfDate: found.asOfDate,
    balanceYuan: found.balanceYuan,
    pendingReview: found.pendingReview,
    allowedOpeningTreatments: found.allowedOpeningTreatments,
    canRegisterPostOpening: found.canRegisterPostOpening,
    canRegisterHistorical: found.canRegisterHistorical,
    directConfirmForHistorical: found.directConfirmForHistorical,
    requiresPasswordForHistorical: found.requiresPasswordForHistorical
  };
});

const selectedAccountMeta = computed(() =>
  options.value?.accounts?.find(item => item.scopeKey === form.scopeKey) ?? null
);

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
  account: selectedAccount,
  receivedOn: receivedOnRef,
  openingTreatment: openingTreatmentRef,
  isResubmit,
  receiptLabel: "垫资/借款"
});

const isHistoricalMode = computed(() => form.openingTreatment === "included_in_opening");

const disallowUnknownContributor = computed(() => isHistoricalMode.value);

const contributorKindOptions = computed(() => [
  { label: "我方公司", value: "company" },
  { label: "施工企业", value: "construction_enterprise" },
  { label: "个人", value: "person" },
  { label: "其他出资方", value: "other" },
  {
    label: disallowUnknownContributor.value
      ? "待核对（历史垫资必须明确实际出资方）"
      : "待核对",
    value: "unknown",
    disabled: disallowUnknownContributor.value
  }
]);

const contributorChoices = computed(() => {
  const list = form.contributorKind === "company"
    ? (options.value?.companies ?? [])
    : (options.value?.constructionEnterprises ?? []);
  return list.map(item => ({ label: item.name, value: item.id }));
});

const contributorNameSuggestions = computed(() => {
  if (form.contributorKind !== "person" && form.contributorKind !== "other") return [];
  return (options.value?.existingContributors ?? [])
    .filter(item => item.contributorKind === form.contributorKind)
    .map(item => item.contributorName);
});

const projectOptions = computed(() => [
  { label: "公司日常 / 暂不指定项目", value: "" },
  ...(options.value?.projects ?? []).map(project => ({
    label: `${project.name}（${project.code}）`,
    value: project.id
  }))
]);

const currentContributorLabel = computed(() => {
  if (["person", "other"].includes(form.contributorKind)) return form.contributorName.trim();
  if (["company", "construction_enterprise"].includes(form.contributorKind)) {
    return contributorChoices.value.find(item => item.value === form.contributorId)?.label ?? "";
  }
  return form.contributorKind === "unknown" ? "待核对" : "";
});

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!form.scopeKey) items.push("收款资金账户");
  if (!form.receivedOn) items.push("实际到账日期");
  if (!form.contributorKind) items.push("实际出资方类型");
  if (["company", "construction_enterprise"].includes(form.contributorKind) && !form.contributorId) {
    items.push("实际出资单位");
  }
  if (["person", "other"].includes(form.contributorKind) && !form.contributorName.trim()) {
    items.push("实际出资方姓名或名称");
  }
  if (!form.amountYuan.trim()) items.push("全额借入本金金额");
  if (!form.evidenceReference.trim()) items.push("实际到账核对依据");
  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    items.push("本人当前密码二次确认");
  }
  return items;
});

const actionBarAmountText = computed(() =>
  form.amountYuan.trim() ? formatLedgerMoney(form.amountYuan.trim()) : undefined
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
  formKey: "fund_advance",
  schemaVersion: 1,
  enabled: draftEnabled,
  autoRestoreFromRoute: false,
  isSubmitting: submitting,
  getSnapshot: () => {
    const accountName = selectedAccountMeta.value?.name ?? "";
    const contributorLabel =
      ["person", "other"].includes(form.contributorKind)
        ? form.contributorName.trim()
        : ["company", "construction_enterprise"].includes(form.contributorKind)
          ? (contributorChoices.value.find(item => item.value === form.contributorId)?.label ?? "")
          : "";
    const titleBase = accountName ? `${accountName} · 垫资与借款` : "垫资与借款";
    return {
      title: contributorLabel ? `${titleBase}（${contributorLabel}）` : titleBase,
      amountText: formatDraftAmountText(form.amountYuan),
      projectId: form.projectId || null,
      scopeKey: form.scopeKey || null,
      payload: {
        scopeKey: form.scopeKey,
        receivedOn: form.receivedOn,
        openingTreatment: form.openingTreatment,
        contributorKind: form.contributorKind,
        contributorId: form.contributorId,
        contributorName: form.contributorName,
        projectId: form.projectId,
        amountYuan: form.amountYuan,
        evidenceReference: form.evidenceReference,
        note: form.note,
        savedOpeningTreatment: form.openingTreatment,
        savedAnchorAsOfDate: selectedAccountMeta.value?.asOfDate ?? null
      },
      attachments: evidenceFile.value
        ? [{ slotKey: "evidence", fileId: evidenceFile.value.id }]
        : []
    };
  },
  applyDraft: async (draft) => {
    const data = draft.payload ?? {};
    const warnings: string[] = [];
    const accounts = options.value?.accounts ?? [];
    const savedScopeKey = readDraftString(data, "scopeKey");
    if (savedScopeKey) {
      if (accounts.some(acc => acc.scopeKey === savedScopeKey)) {
        form.scopeKey = savedScopeKey;
      } else {
        form.scopeKey = "";
        warnings.push("原草稿所选收款资金账户已失效或不在当前可用列表，请重新选择账户");
      }
    } else {
      form.scopeKey = "";
    }

    const savedProjectId = readDraftString(data, "projectId");
    if (savedProjectId) {
      if ((options.value?.projects ?? []).some(p => p.id === savedProjectId)) {
        form.projectId = savedProjectId;
      } else {
        form.projectId = "";
        warnings.push("原草稿所选关联项目已不在当前可选列表，请重新确认项目归属");
      }
    } else {
      form.projectId = "";
    }

    form.receivedOn = readDraftString(data, "receivedOn", chinaDateOnly());
    const savedTreatment = readDraftString(
      data,
      "savedOpeningTreatment",
      readDraftString(data, "openingTreatment", "post_opening_add")
    );
    if (savedTreatment === "included_in_opening" || savedTreatment === "post_opening_add") {
      form.openingTreatment = savedTreatment;
    }

    const rawKind = readDraftString(data, "contributorKind");
    const validKinds = ["company", "construction_enterprise", "person", "other", "unknown"];
    form.contributorKind = (validKinds.includes(rawKind) ? rawKind : "") as FundAdvanceContributorKind | "";
    form.contributorName = readDraftString(data, "contributorName");
    const savedContributorId = readDraftString(data, "contributorId");
    if (form.contributorKind === "company" || form.contributorKind === "construction_enterprise") {
      const list = form.contributorKind === "company"
        ? (options.value?.companies ?? [])
        : (options.value?.constructionEnterprises ?? []);
      if (savedContributorId && list.some(item => item.id === savedContributorId)) {
        form.contributorId = savedContributorId;
      } else if (savedContributorId) {
        form.contributorId = "";
        warnings.push("原草稿所选实际出资单位已不在当前企业库列表，请重新选择");
      } else {
        form.contributorId = "";
      }
    } else {
      form.contributorId = "";
    }

    form.amountYuan = readDraftString(data, "amountYuan");
    form.evidenceReference = readDraftString(data, "evidenceReference");
    form.note = readDraftString(data, "note");
    form.confirmationPassword = "";
    evidenceFile.value = extractDraftAttachmentMeta(draft.attachments, "evidence");

    await nextTick();

    const currentAsOfDate = selectedAccountMeta.value?.asOfDate ?? null;
    const savedAnchorAsOfDate = readDraftString(data, "savedAnchorAsOfDate");
    if (
      (savedTreatment === "included_in_opening" || savedTreatment === "post_opening_add") &&
      form.openingTreatment !== savedTreatment
    ) {
      warnings.push(
        `原草稿保存时的余额口径为「${formatReceiptOpeningTreatmentLabel(savedTreatment)}」，因账户最近余额核对日（${currentAsOfDate ?? "未登记"}）推进或权限变化，已自动调整为「${formatReceiptOpeningTreatmentLabel(form.openingTreatment)}」，请核对后再提交`
      );
    } else if (savedAnchorAsOfDate && currentAsOfDate && savedAnchorAsOfDate !== currentAsOfDate) {
      warnings.push(
        `收款账户最近余额核对日已由 ${savedAnchorAsOfDate} 更新为 ${currentAsOfDate}，请复核到账日期与余额口径`
      );
    }

    if (rawKind === "unknown" && form.contributorKind !== "unknown") {
      warnings.push("历史垫资要求明确实际出资方，原草稿中的「待核对」出资方已清空，请重新选择");
    }

    if (openingPolicy.datePolicyError.value) {
      warnings.push(`当前草稿日期或口径存在限制：${openingPolicy.datePolicyError.value}`);
    }
    draftRecheckWarnings.value = warnings;
  }
});

async function handleManualSaveDraft() {
  const saved = await formDraft.saveDraft();
  if (saved) {
    toastSuccess("草稿已保存");
  }
}

async function resetFormForNextEntry() {
  const preservedScopeKey = form.scopeKey;
  let refreshError = "";
  try {
    options.value = await fetchFundAdvanceContributorOptions();
  } catch (failure) {
    refreshError = formatUnknownApiError(failure, "刷新最新账户与出资方选项失败，请重试");
  }
  const accounts = options.value?.accounts ?? [];
  if (preservedScopeKey && accounts.some(acc => acc.scopeKey === preservedScopeKey)) {
    form.scopeKey = preservedScopeKey;
  } else if (accounts.length === 1) {
    form.scopeKey = accounts[0]!.scopeKey;
  } else {
    form.scopeKey = "";
  }
  form.receivedOn = chinaDateOnly();
  form.openingTreatment = selectedAccount.value?.allowedOpeningTreatments?.includes("post_opening_add")
    ? "post_opening_add"
    : "included_in_opening";
  form.contributorKind = "";
  form.contributorId = "";
  form.contributorName = "";
  form.projectId = "";
  form.amountYuan = "";
  form.evidenceReference = "";
  form.note = "";
  form.confirmationPassword = "";
  form.idempotencyKey = crypto.randomUUID();
  evidenceFile.value = null;
  stagedEvidenceFiles.value = [];
  draftRecheckWarnings.value = [];
  submitError.value = refreshError;
  await nextTick();
}

async function handleSaveDraftAndStartNext() {
  if (submitting.value || uploading.value || formDraft.status.value === "conflict") return;
  const result = await formDraft.saveDraftAndStartNext(resetFormForNextEntry);
  notifySaveDraftAndStartNextResult(result, {
    errorMessage: formDraft.errorMessage.value
  });
}

watch(isHistoricalMode, (historical) => {
  if (historical && form.contributorKind === "unknown") {
    form.contributorKind = "";
  }
});

function onContributorKindChange() {
  form.contributorId = "";
  form.contributorName = "";
}

async function uploadAdvanceEvidenceWithCapability(
  scopeKey: string,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchFundAccount(scopeKey);
  const operationAllowed = capability.canRegisterAdvance;
  if (!operationAllowed) throw new Error("当前岗位无权上传垫资/借款凭证");
  return uploadFundAdvanceEvidence(file, idempotencyKey);
}

async function registerAdvanceWithCapability(
  payload: Parameters<typeof registerFundAdvance>[0]
) {
  const capability = await fetchFundAccount(payload.scopeKey);
  const operationAllowed = capability.canRegisterAdvance;
  if (!operationAllowed) throw new Error("当前岗位无权办理该账户垫资/借款登记");
  return registerFundAdvance(payload);
}

async function resubmitAdvanceWithCapability(
  id: string,
  payload: Parameters<typeof resubmitFundAdvance>[1]
) {
  const capability = await fetchFundAdvanceDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitFundAdvance(id, payload);
}

async function updateAdvanceDraftWithCapability(
  id: string,
  payload: Parameters<typeof updateFundAdvanceDraft>[1]
) {
  const capability = await fetchFundAdvanceDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许保存草稿修改");
  return updateFundAdvanceDraft(id, payload);
}

function validateCommonPayload(): { normalizedAmount: string } | null {
  if (!selectedAccountMeta.value) {
    submitError.value = "请选择收款资金账户";
    return null;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return null;
  }
  let normalizedAmount: string | null = null;
  try {
    normalizedAmount = normalizeBusinessAmount(form.amountYuan.trim());
  } catch {
    normalizedAmount = null;
  }
  if (!normalizedAmount || normalizedAmount === "0.0000") {
    submitError.value = "请填写正数的到账本金金额（最多保留四位小数）";
    return null;
  }
  if (!form.contributorKind) {
    submitError.value = "请选择实际出资方类型";
    return null;
  }
  if (disallowUnknownContributor.value && form.contributorKind === "unknown") {
    submitError.value = "历史垫资/借款须全额记账并纳入出资方滚动待还台账，必须明确实际出资方";
    return null;
  }
  if (["company", "construction_enterprise"].includes(form.contributorKind) && !form.contributorId) {
    submitError.value = "请从列表选择实际出资单位";
    return null;
  }
  if (["person", "other"].includes(form.contributorKind) && !form.contributorName.trim()) {
    submitError.value = "请填写实际出资方姓名或名称";
    return null;
  }
  if (!form.receivedOn) {
    submitError.value = "请选择实际到账日期";
    return null;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写实际到账核对依据";
    return null;
  }
  return { normalizedAmount };
}

async function saveEntityDraft() {
  if (!isDraftEntityEdit.value || !editId.value || submitting.value || savingEntityDraft.value) return;
  submitError.value = "";
  const validated = validateCommonPayload();
  if (!validated || !form.contributorKind) return;
  savingEntityDraft.value = true;
  try {
    const updated = await updateAdvanceDraftWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      scopeKey: form.scopeKey,
      openingTreatment: "included_in_opening",
      contributorKind: form.contributorKind,
      contributorId: ["company", "construction_enterprise"].includes(form.contributorKind) ? form.contributorId : null,
      contributorName: ["person", "other"].includes(form.contributorKind) ? form.contributorName.trim() : null,
      projectId: form.projectId || null,
      amountYuan: validated.normalizedAmount,
      receivedOn: form.receivedOn,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null
    });
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    initialFormSnapshot.value = serializeFormSnapshot();
    broadcastWorkItemsMutated(auth.user?.id, `/fund-account-advance-receipts/${updated.id}/draft`);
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
  if (!form.scopeKey) {
    submitError.value = "请先选择收款资金账户后再上传凭证附件";
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    return;
  }
  uploading.value = true;
  submitError.value = "";
  try {
    evidenceFile.value = await uploadAdvanceEvidenceWithCapability(form.scopeKey, raw, crypto.randomUUID());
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
  const validated = validateCommonPayload();
  if (!validated || !selectedAccountMeta.value || !form.contributorKind) return;
  const { normalizedAmount } = validated;
  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    submitError.value = "该笔历史补录将一步生效，请输入本人当前密码二次确认";
    return;
  }

  submitting.value = true;
  try {
    if (isResubmit.value && editId.value) {
      const updated = await resubmitAdvanceWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        scopeKey: form.scopeKey,
        openingTreatment: "included_in_opening",
        contributorKind: form.contributorKind,
        contributorId: ["company", "construction_enterprise"].includes(form.contributorKind) ? form.contributorId : null,
        contributorName: ["person", "other"].includes(form.contributorKind) ? form.contributorName.trim() : null,
        projectId: form.projectId || null,
        amountYuan: normalizedAmount,
        receivedOn: form.receivedOn,
        evidenceReference: form.evidenceReference.trim(),
        evidenceFileId: evidenceFile.value?.id ?? null,
        note: form.note.trim() || null
      });
      unsavedGuard.markSubmitted();
      broadcastWorkItemsMutated(auth.user?.id, `/fund-account-advance-receipts/${updated.id}/resubmit`);
      toastSuccess("已修改并重新提交财务主管复核");
      const projectName = options.value?.projects?.find(p => p.id === form.projectId)?.name ?? "公司日常";
      submittedResult.value = {
        code: updated.code ?? "",
        statusLabel: "待财务复核",
        statusTone: "primary",
        title: "垫资/借款记录已重新提交复核",
        subtitle: "已提交财务主管复核，审核确认后同步更新出资方待还本金台账；可前往详情页跟进进度。",
        amountText: formatLedgerMoney(normalizedAmount),
        scopeLabel: [selectedAccountMeta.value?.name, projectName].filter(Boolean).join(" · "),
        contributorLabel: currentContributorLabel.value,
        approvalRoute: ["修改重提", "财务主管复核确认"],
        smsTimingHint: "本单据已进入待财务主管复核队列，财务主管可在资金账户台账办理复核；可点击下方「查看单据详情」查阅。",
        detailPath: `/资金账户/垫资借款/${encodeURIComponent(updated.id)}`
      };
      return;
    }

    const receipt = await registerAdvanceWithCapability({
      scopeKey: form.scopeKey,
      expectedRegistrationId:
        form.openingTreatment === "post_opening_add"
          ? selectedAccountMeta.value.currentRegistrationId
          : null,
      openingTreatment: form.openingTreatment,
      idempotencyKey: form.idempotencyKey,
      contributorKind: form.contributorKind,
      contributorId: ["company", "construction_enterprise"].includes(form.contributorKind) ? form.contributorId : null,
      contributorName: ["person", "other"].includes(form.contributorKind) ? form.contributorName.trim() : null,
      projectId: form.projectId || null,
      amountYuan: normalizedAmount,
      receivedOn: form.receivedOn,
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
    const projectName = options.value?.projects?.find(p => p.id === form.projectId)?.name ?? "公司日常";
    toastSuccess(
      isPending
        ? "已提交财务主管复核（不动余额）"
        : form.openingTreatment === "included_in_opening"
          ? "历史垫资/借款已直接生效（不动余额）"
          : "垫资/借款到账已生效，账户余额与本金台账已同步更新"
    );
    submittedResult.value = {
      code: receipt.code ?? "",
      statusLabel: isPending ? "待财务复核" : "已生效",
      statusTone: isPending ? "primary" : "success",
      title: isPending ? "垫资/借款记录已提交复核" : "垫资/借款记录已登记生效",
      subtitle: isPending
        ? "历史垫资/借款已提交财务主管复核（不动余额），复核确认后计入出资方待还本金台账。"
        : form.openingTreatment === "included_in_opening"
          ? "历史垫资/借款已直接生效（不动当前账户余额），已计入出资方滚动待还本金台账。"
          : "垫资/借款到账已生效，账户余额与出资方本金台账已同步更新。",
      amountText: formatLedgerMoney(normalizedAmount),
      scopeLabel: [selectedAccountMeta.value?.name, projectName].filter(Boolean).join(" · "),
      contributorLabel: currentContributorLabel.value,
      approvalRoute: isPending ? ["制单提交", "财务主管复核确认"] : [],
      smsTimingHint: isPending
        ? "本单据已进入待财务主管复核队列，财务主管可在资金账户台账办理复核；可点击下方「查看单据详情」跟进进度。"
        : "本单据已直接生效入账，无需等待审批短信通知；可点击下方「查看单据详情」查阅归档凭证。",
      detailPath: `/资金账户/垫资借款/${encodeURIComponent(receipt.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "垫资/借款提交失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}

async function initPage() {
  loading.value = true;
  loadError.value = "";
  try {
    options.value = await fetchFundAdvanceContributorOptions();
    if (editId.value) {
      const detail = await fetchFundAdvanceDetail(editId.value);
      editStatus.value = detail.status;
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      returnReasonBanner.value = detail.returnReason ?? "";
      form.scopeKey = detail.scopeKey;
      form.receivedOn = detail.receivedOn;
      form.openingTreatment = "included_in_opening";
      form.contributorKind = detail.contributorKind;
      form.contributorId = detail.contributorId ?? "";
      form.contributorName = ["person", "other"].includes(detail.contributorKind)
        ? (detail.contributorNameSnapshot ?? "")
        : "";
      form.projectId = detail.projectId ?? "";
      form.amountYuan = detail.amountYuan;
      form.evidenceReference = detail.evidenceReference;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
    } else {
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        const accounts = options.value.accounts ?? [];
        const queryScope = typeof route.query.account === "string" ? route.query.account : "";
        const queryProject =
          typeof route.query.projectId === "string"
            ? route.query.projectId
            : (typeof route.query.advanceForProject === "string" ? route.query.advanceForProject : "");
        if (accounts.some(acc => acc.scopeKey === queryScope)) {
          form.scopeKey = queryScope;
        } else if (accounts.length === 1) {
          form.scopeKey = accounts[0]!.scopeKey;
        }
        if (queryProject && (options.value.projects ?? []).some(p => p.id === queryProject)) {
          form.projectId = queryProject;
        }
        formDraft.markBaseline();
      }
    }
    initialFormSnapshot.value = serializeFormSnapshot();
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "垫资/借款登记选项读取失败，请刷新重试");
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
    :title="isDraftEntityEdit ? '编辑垫资/借款草稿' : isResubmit ? '修改并重新提交垫资/借款记录' : '登记项目垫资与借款'"
    subtitle="支持公共现金与启用中的公司资金账户。仅管理本金与出资方明细，不涉及利息；历史垫资按基准核对日自动防错，绝不重复增加账户余额。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? submittedResult.statusLabel : ''"
    :status-tone="submittedResult ? submittedResult.statusTone : 'default'"
    back-to="/资金账户?tab=advance-receipts"
    back-label="返回垫资与借款列表"
    :busy="submitting || savingEntityDraft"
    :sticky-footer="!submittedResult && !loading && !loadError"
  >
    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-text="submittedResult.amountText"
      amount-label="借入本金金额"
      business-type-label="项目垫资与借款"
      :scope-label="submittedResult.scopeLabel"
      payer-label="实际出资方"
      :payer-name="submittedResult.contributorLabel"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续登记"
      :show-create-another="!isResubmit"
      secondary-action-label="返回垫资与借款列表"
      secondary-action-to="/资金账户?tab=advance-receipts"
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
        title="草稿恢复后已按最新账户核对日与出资方规则复检，请确认后再提交"
        :message="draftRecheckWarnings.join('；')"
      />
      <t-card
        title="一、收款账户与接管基准日口径"
        :bordered="true"
      >
        <div class="fund-receipt-form__grid">
          <div class="fund-receipt-form__field">
            <label>收款资金账户（必填）</label>
            <t-select
              v-model="form.scopeKey"
              :options="accountOptions"
              placeholder="选择公共现金或启用公司资金账户"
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
          v-if="selectedAccountMeta"
          class="fund-receipt-form__anchor-bar"
        >
          <span>账户最近余额核对日：<strong class="jg-mono-code">{{ selectedAccountMeta.asOfDate }}</strong></span>
          <span>当前系统登记余额：<strong class="jg-money">{{ formatLedgerMoney(selectedAccountMeta.balanceYuan) }}</strong></span>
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
        title="二、出资方与借入本金金额"
        :bordered="true"
      >
        <div class="fund-receipt-form__grid">
          <div class="fund-receipt-form__field">
            <label>实际出资方类型（必填）</label>
            <t-select
              v-model="form.contributorKind"
              :options="contributorKindOptions"
              placeholder="请选择实际出资方类型"
              :disabled="submitting"
              @change="onContributorKindChange"
            />
          </div>

          <div
            v-if="form.contributorKind === 'company' || form.contributorKind === 'construction_enterprise'"
            class="fund-receipt-form__field"
          >
            <label>实际出资单位（必填）</label>
            <t-select
              v-model="form.contributorId"
              :options="contributorChoices"
              filterable
              placeholder="从企业库选择实际出资单位"
              :disabled="submitting"
            />
          </div>

          <div
            v-if="form.contributorKind === 'person' || form.contributorKind === 'other'"
            class="fund-receipt-form__field"
          >
            <label>实际出资方姓名或名称（必填，支持已有出资方联想防写重）</label>
            <t-auto-complete
              v-model="form.contributorName"
              :options="contributorNameSuggestions"
              filterable
              highlight-keyword
              clearable
              placeholder="优先从已有出资方选择，或输入新增出资方全称"
              :disabled="submitting"
            />
          </div>

          <div class="fund-receipt-form__field">
            <label>关联项目（可选）</label>
            <t-select
              v-model="form.projectId"
              :options="projectOptions"
              filterable
              placeholder="留空视为公司日常或待指定项目"
              :disabled="submitting"
            />
          </div>
        </div>

        <div class="fund-receipt-form__grid">
          <div class="fund-receipt-form__field">
            <label>全额借入本金金额（必填）</label>
            <JgMoneyInput
              v-model="form.amountYuan"
              unit="yuan"
              :max-decimals="4"
              required
              placeholder="例如 100000.00"
              :disabled="submitting"
            />
          </div>
        </div>

        <t-alert
          v-if="isHistoricalMode"
          theme="info"
          message="已统一采用「全额录借入 + 逐笔补录已归还」记账：此处按原借入全额入账（不重复增加当前余额），若历史或接管后已线下归还部分/全部本金，请在「待归还本金 → 补录已归还本金」逐笔补录，系统将按同一出资方自动滚动抵扣。"
        />
      </t-card>

      <t-card
        title="三、到账核对依据、选填凭证与确认"
        :bordered="true"
      >
        <div class="fund-receipt-form__field">
          <label>实际到账核对依据（必填）</label>
          <t-textarea
            v-model="form.evidenceReference"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="请写明银行回单号、借条编号、现金收据号或出资方确认记录"
            :disabled="submitting"
          />
        </div>

        <div class="fund-receipt-form__field">
          <label>凭证附件（可选，图片或 PDF）</label>
          <DurableFilePicker
            ref="evidencePickerRef"
            :model-value="stagedEvidenceFiles"
            :owner="auth.user?.id || 'fund-advance'"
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
            placeholder="可补充历史垫资背景或历史归还说明"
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
            placeholder="请输入本人登录密码以一步确认历史垫资补录"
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
        amount-label="借入本金"
        cancel-label="取消返回"
        draft-label="保存草稿"
        :show-draft="!isResubmit || isDraftEntityEdit"
        :primary-label="primaryActionLabel"
        :busy="submitting || savingEntityDraft"
        :draft-loading="isDraftEntityEdit ? savingEntityDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="savingEntityDraft || uploading || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="savingEntityDraft || uploading || Boolean(openingPolicy.datePolicyError.value)"
        @cancel="router.push('/资金账户?tab=advance-receipts')"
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
