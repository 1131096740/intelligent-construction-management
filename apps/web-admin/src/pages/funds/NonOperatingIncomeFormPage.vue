<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { toastSuccess } from "../../lib/feedback-toast";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import { useAuthStore } from "../../auth/auth.store";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import { fetchFundAccount } from "../../api/fund-account.api";
import type {
  FundReceiptEvidenceFile,
  FundReceiptOpeningTreatment
} from "../../api/fund-account-advance.api";
import {
  fetchNonOperatingIncomeDetail,
  fetchNonOperatingIncomeOptions,
  NON_OPERATING_INCOME_CATEGORY_OPTIONS,
  registerNonOperatingIncome,
  resubmitNonOperatingIncome,
  updateNonOperatingIncomeDraft,
  uploadNonOperatingIncomeEvidence,
  type NonOperatingIncomeCategory,
  type NonOperatingIncomeOptions,
  type NonOperatingIncomeStatus
} from "../../api/non-operating-income.api";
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
const evidencePickerScope = `non-operating-income:${crypto.randomUUID()}`;
const runAttachmentMutation = async (task: () => Promise<void>) => { await task(); };

const editId = computed(() => (typeof route.params.id === "string" ? route.params.id : null));
const isResubmit = computed(() => Boolean(editId.value));
const loading = ref(true);
const submitting = ref(false);
const uploading = ref(false);
const loadError = ref("");
const submitError = ref("");

const editRevision = ref(1);
const editCode = ref("");
const editStatus = ref<NonOperatingIncomeStatus>("returned");
const editCanEditDraft = ref(false);
const savingEntityDraft = ref(false);
const isEntityDraft = computed(() => isResubmit.value && editStatus.value === "draft");
const returnReasonBanner = ref("");
const options = ref<NonOperatingIncomeOptions | null>(null);
const evidenceFile = ref<FundReceiptEvidenceFile | null>(null);
const draftRecheckWarnings = ref<string[]>([]);
const submittedResult = ref<{
  code: string;
  statusLabel: string;
  statusTone: "success" | "primary";
  title: string;
  subtitle: string;
  amountText: string;
  categoryLabel: string;
  scopeLabel: string;
  payerName: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);

const form = reactive({
  scopeKey: "",
  receivedOn: chinaDateOnly(),
  openingTreatment: "post_opening_add" as FundReceiptOpeningTreatment,
  projectId: "",
  incomeCategory: "scrap_sale" as NonOperatingIncomeCategory,
  payerName: "",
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
    projectId: form.projectId,
    incomeCategory: form.incomeCategory,
    payerName: form.payerName,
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

const selectedAccountMeta = computed(() =>
  options.value?.accounts.find(item => item.scopeKey === form.scopeKey) ?? null
);

const selectedAccount = computed<FundAccountOpeningContext | null>(() => {
  const acc = selectedAccountMeta.value;
  if (!acc) return null;
  return {
    asOfDate: acc.asOfDate,
    balanceYuan: acc.balanceYuan,
    pendingReview: acc.pendingReview,
    allowedOpeningTreatments: acc.allowedOpeningTreatments,
    canRegisterPostOpening: acc.canRegisterPostOpening,
    canRegisterHistorical: acc.canRegisterHistorical,
    directConfirmForHistorical: acc.directConfirmForHistorical,
    requiresPasswordForHistorical: acc.requiresPasswordForHistorical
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
  account: selectedAccount,
  receivedOn: receivedOnRef,
  openingTreatment: openingTreatmentRef,
  isResubmit,
  receiptLabel: "营业外收入"
});

const projectOptions = computed(() => [
  { label: "公司日常（不归属具体项目）", value: "" },
  ...(options.value?.projects ?? []).map(project => ({
    label: `${project.name}（${project.code}）`,
    value: project.id
  }))
]);

const categoryOptions = computed(() =>
  options.value?.incomeCategories?.length
    ? options.value.incomeCategories
    : NON_OPERATING_INCOME_CATEGORY_OPTIONS
);

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!form.scopeKey) items.push("收款资金账户");
  if (!form.receivedOn) items.push("实际到账日期");
  if (!form.incomeCategory) items.push("营业外收入分类");
  if (!form.payerName.trim()) items.push("付款方 / 收入来源名称");
  if (!form.amountYuan.trim()) items.push("实收金额");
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
  isEntityDraft.value
    ? "重新提交复核"
    : isResubmit.value
      ? "保存并重新提交复核"
      : openingPolicy.willDirectConfirm.value
        ? "确认登记并生效"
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


const draftEnabled = computed(() => !isResubmit.value);
const formDraft = useServerFormDraft({
  formKey: "non_operating_income",
  schemaVersion: 1,
  enabled: draftEnabled,
  autoRestoreFromRoute: false,
  isSubmitting: submitting,
  getSnapshot: () => {
    const accountName = selectedAccountMeta.value?.name ?? "";
    const payer = form.payerName.trim();
    const titleBase = accountName ? `${accountName} · 营业外收入` : "营业外收入";
    return {
      title: payer ? `${titleBase}（${payer}）` : titleBase,
      amountText: formatDraftAmountText(form.amountYuan),
      projectId: form.projectId || null,
      scopeKey: form.scopeKey || null,
      payload: {
        scopeKey: form.scopeKey,
        receivedOn: form.receivedOn,
        openingTreatment: form.openingTreatment,
        projectId: form.projectId,
        incomeCategory: form.incomeCategory,
        payerName: form.payerName,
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
        warnings.push("原草稿所选归属项目已不在当前可选列表，请重新确认归属项目");
      }
    } else {
      form.projectId = "";
    }

    const savedCategory = readDraftString(data, "incomeCategory", "scrap_sale");
    if (categoryOptions.value.some(opt => opt.value === savedCategory)) {
      form.incomeCategory = savedCategory as NonOperatingIncomeCategory;
    } else {
      form.incomeCategory = "scrap_sale";
      warnings.push("原草稿所选营业外收入分类已调整，请重新确认收入分类");
    }

    form.receivedOn = readDraftString(data, "receivedOn", chinaDateOnly());
    form.payerName = readDraftString(data, "payerName");
    form.amountYuan = readDraftString(data, "amountYuan");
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

    const currentAsOfDate = selectedAccountMeta.value?.asOfDate ?? null;
    const savedAnchorAsOfDate = readDraftString(data, "savedAnchorAsOfDate");
    if (
      (savedTreatment === "included_in_opening" || savedTreatment === "post_opening_add") &&
      form.openingTreatment !== savedTreatment
    ) {
      warnings.push(
        `原草稿保存时的余额口径为「${formatReceiptOpeningTreatmentLabel(savedTreatment)}」，因账户最近余额核对日（${currentAsOfDate ?? "未登记"}）推进或权限变化，已自动切换为「${formatReceiptOpeningTreatmentLabel(form.openingTreatment)}」，请核对后再提交`
      );
    } else if (savedAnchorAsOfDate && currentAsOfDate && savedAnchorAsOfDate !== currentAsOfDate) {
      warnings.push(
        `收款账户最近余额核对日已由 ${savedAnchorAsOfDate} 更新为 ${currentAsOfDate}，请复核到账日期与余额口径`
      );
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
    options.value = await fetchNonOperatingIncomeOptions();
  } catch (failure) {
    refreshError = formatUnknownApiError(failure, "刷新最新账户选项失败，请重试");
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
  form.projectId = "";
  form.incomeCategory = "scrap_sale";
  form.payerName = "";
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

function parsePositiveCents(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+(?:\.\d{1,2})?$/u.test(trimmed)) return null;
  const [intPart, fracPart = ""] = trimmed.split(".");
  const cents = BigInt(intPart) * 100n + BigInt(fracPart.padEnd(2, "0"));
  return cents > 0n ? cents : null;
}

function centsToYuanInput(cents: bigint): string {
  const whole = cents / 100n;
  const frac = (cents % 100n).toString().padStart(2, "0");
  return `${whole}.${frac}`;
}

async function uploadNonOperatingIncomeEvidenceWithCapability(
  scopeKey: string,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchFundAccount(scopeKey);
  const operationAllowed = capability.canRegisterAdvance;
  if (!operationAllowed) throw new Error("当前岗位无权上传营业外收入凭证");
  return uploadNonOperatingIncomeEvidence(file, idempotencyKey);
}

async function registerNonOperatingIncomeWithCapability(
  payload: Parameters<typeof registerNonOperatingIncome>[0]
) {
  const capability = await fetchFundAccount(payload.scopeKey);
  const operationAllowed = capability.canRegisterAdvance;
  if (!operationAllowed) throw new Error("当前岗位无权办理该账户营业外收入登记");
  return registerNonOperatingIncome(payload);
}

async function updateNonOperatingIncomeDraftWithCapability(
  id: string,
  payload: Parameters<typeof updateNonOperatingIncomeDraft>[1]
) {
  const capability = await fetchNonOperatingIncomeDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许编辑草稿");
  return updateNonOperatingIncomeDraft(id, payload);
}

async function resubmitNonOperatingIncomeWithCapability(
  id: string,
  payload: Parameters<typeof resubmitNonOperatingIncome>[1]
) {
  const capability = await fetchNonOperatingIncomeDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitNonOperatingIncome(id, payload);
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
    evidenceFile.value = await uploadNonOperatingIncomeEvidenceWithCapability(form.scopeKey, raw, crypto.randomUUID());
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

async function saveEntityDraft() {
  if (!isEntityDraft.value || !editId.value) return;
  submitError.value = "";
  if (!selectedAccountMeta.value) {
    submitError.value = "请选择收款资金账户";
    return;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return;
  }
  if (!form.incomeCategory) {
    submitError.value = "请选择营业外收入分类";
    return;
  }
  if (!form.payerName.trim()) {
    submitError.value = "请填写付款方或收入来源名称";
    return;
  }
  const cents = parsePositiveCents(form.amountYuan);
  if (!cents) {
    submitError.value = "请填写正数的实收金额（元），最多保留两位小数";
    return;
  }
  if (!form.receivedOn) {
    submitError.value = "请选择实际到账日期";
    return;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写实际到账核对依据";
    return;
  }

  savingEntityDraft.value = true;
  try {
    const updated = await updateNonOperatingIncomeDraftWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      scopeKey: form.scopeKey,
      openingTreatment: "included_in_opening",
      projectId: form.projectId || null,
      incomeCategory: form.incomeCategory,
      payerName: form.payerName.trim(),
      amountYuan: centsToYuanInput(cents),
      receivedOn: form.receivedOn,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null
    });
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    editCanEditDraft.value = Boolean(updated.canEditDraft);
    initialFormSnapshot.value = serializeFormSnapshot();
    broadcastWorkItemsMutated(auth.user?.id, `/non-operating-incomes/${updated.id}/draft`);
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
    submitError.value = "请选择收款资金账户";
    return;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return;
  }
  if (!form.incomeCategory) {
    submitError.value = "请选择营业外收入分类";
    return;
  }
  if (!form.payerName.trim()) {
    submitError.value = "请填写付款方或收入来源名称";
    return;
  }
  const cents = parsePositiveCents(form.amountYuan);
  if (!cents) {
    submitError.value = "请填写正数的实收金额（元），最多保留两位小数";
    return;
  }
  if (!form.receivedOn) {
    submitError.value = "请选择实际到账日期";
    return;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写实际到账核对依据";
    return;
  }
  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    submitError.value = "该笔历史补录将一步生效，请输入本人当前密码二次确认";
    return;
  }

  submitting.value = true;
  try {
    if (isResubmit.value && editId.value) {
      const updated = await resubmitNonOperatingIncomeWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        scopeKey: form.scopeKey,
        openingTreatment: "included_in_opening",
        projectId: form.projectId || null,
        incomeCategory: form.incomeCategory,
        payerName: form.payerName.trim(),
        amountYuan: centsToYuanInput(cents),
        receivedOn: form.receivedOn,
        evidenceReference: form.evidenceReference.trim(),
        evidenceFileId: evidenceFile.value?.id ?? null,
        note: form.note.trim() || null
      });
      unsavedGuard.markSubmitted();
      broadcastWorkItemsMutated(auth.user?.id, `/non-operating-incomes/${updated.id}/resubmit`);
      toastSuccess("已修改并重新提交财务主管复核");
      const categoryLabel =
        categoryOptions.value.find(item => item.value === form.incomeCategory)?.label ?? "营业外收入";
      const projectName = options.value?.projects.find(p => p.id === form.projectId)?.name ?? "公司日常";
      submittedResult.value = {
        code: updated.code,
        statusLabel: "待财务复核",
        statusTone: "primary",
        title: "营业外收入已重新提交复核",
        subtitle: "已提交财务主管复核，审核确认后同步更新账户与经营台账；可前往详情页跟进进度。",
        amountText: formatLedgerMoney(centsToYuanInput(cents)),
        categoryLabel,
        scopeLabel: [selectedAccountMeta.value?.name, projectName].filter(Boolean).join(" · "),
        payerName: form.payerName.trim(),
        approvalRoute: ["修改重提", "财务主管复核确认"],
        smsTimingHint: "本单据已进入待财务主管复核队列，财务主管可在资金账户台账办理复核；可点击下方「查看单据详情」查阅。",
        detailPath: `/资金账户/营业外收入/${encodeURIComponent(updated.id)}`
      };
      return;
    }

    const receipt = await registerNonOperatingIncomeWithCapability({
      scopeKey: form.scopeKey,
      expectedRegistrationId:
        form.openingTreatment === "post_opening_add"
          ? selectedAccountMeta.value.currentRegistrationId
          : null,
      openingTreatment: form.openingTreatment,
      idempotencyKey: form.idempotencyKey,
      projectId: form.projectId || null,
      incomeCategory: form.incomeCategory,
      payerName: form.payerName.trim(),
      amountYuan: centsToYuanInput(cents),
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
    const categoryLabel =
      categoryOptions.value.find(item => item.value === form.incomeCategory)?.label ?? "营业外收入";
    const projectName = options.value?.projects.find(p => p.id === form.projectId)?.name ?? "公司日常";
    toastSuccess(
      isPending
        ? "已提交财务主管复核（不动余额）"
        : form.openingTreatment === "included_in_opening"
          ? "历史营业外收入已直接生效（不动余额）"
          : "营业外收入已生效，账户余额与项目经营台账已同步更新"
    );
    submittedResult.value = {
      code: receipt.code,
      statusLabel: isPending ? "待财务复核" : "已生效",
      statusTone: isPending ? "primary" : "success",
      title: isPending ? "营业外收入已提交复核" : "营业外收入已登记生效",
      subtitle: isPending
        ? "历史营业外收入已提交财务主管复核（不动余额），复核确认后正式计入台账。"
        : form.openingTreatment === "included_in_opening"
          ? "历史营业外收入已直接生效（不动当前账户余额），已计入项目/公司营业外收入。"
          : "营业外收入已生效，账户余额与项目经营台账已同步更新。",
      amountText: formatLedgerMoney(centsToYuanInput(cents)),
      categoryLabel,
      scopeLabel: [selectedAccountMeta.value?.name, projectName].filter(Boolean).join(" · "),
      payerName: form.payerName.trim(),
      approvalRoute: isPending ? ["制单提交", "财务主管复核确认"] : [],
      smsTimingHint: isPending
        ? "本单据已进入待财务主管复核队列，财务主管可在资金账户台账办理复核；可点击下方「查看单据详情」跟进进度。"
        : "本单据已直接生效入账，无需等待审批短信通知；可点击下方「查看单据详情」查阅归档凭证。",
      detailPath: `/资金账户/营业外收入/${encodeURIComponent(receipt.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "营业外收入提交失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}

async function initPage() {
  loading.value = true;
  loadError.value = "";
  try {
    options.value = await fetchNonOperatingIncomeOptions();
    if (editId.value) {
      const detail = await fetchNonOperatingIncomeDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      editStatus.value = detail.status;
      editCanEditDraft.value = Boolean(detail.canEditDraft);
      returnReasonBanner.value = detail.returnReason ?? "";
      form.scopeKey = detail.scopeKey;
      form.receivedOn = detail.receivedOn;
      form.openingTreatment = "included_in_opening";
      form.projectId = detail.projectId ?? "";
      form.incomeCategory = detail.incomeCategory;
      form.payerName = detail.payerName;
      form.amountYuan = /^\d+$/u.test(detail.amountCents)
        ? centsToYuanInput(BigInt(detail.amountCents))
        : detail.amountYuan;
      form.evidenceReference = detail.evidenceReference;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
    } else {
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        const accounts = options.value.accounts;
        const queryScope = typeof route.query.account === "string" ? route.query.account : "";
        const queryProject = typeof route.query.projectId === "string" ? route.query.projectId : "";
        if (accounts.some(acc => acc.scopeKey === queryScope)) {
          form.scopeKey = queryScope;
        } else if (accounts.length === 1) {
          form.scopeKey = accounts[0]!.scopeKey;
        }
        if (queryProject && options.value.projects.some(p => p.id === queryProject)) {
          form.projectId = queryProject;
        }
        formDraft.markBaseline();
      }
    }
    initialFormSnapshot.value = serializeFormSnapshot();
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "营业外收入登记选项读取失败，请刷新重试");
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
    :title="isEntityDraft ? '编辑营业外收入草稿' : isResubmit ? '修改并重新提交营业外收入' : '登记营业外收入'"
    subtitle="用于记录废料/废钢变卖、违约金/罚款、保险理赔、政府补贴/退税、利息及其他杂项收入。支持归属具体项目（同步计入项目营业外收入与综合经营盈亏）或公司日常。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? submittedResult.statusLabel : ''"
    :status-tone="submittedResult ? submittedResult.statusTone : 'default'"
    back-to="/资金账户?tab=non-operating-income"
    back-label="返回营业外收入列表"
    :busy="submitting || savingEntityDraft"
    :sticky-footer="!submittedResult && !loading && !loadError"
  >
    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-text="submittedResult.amountText"
      amount-label="实收金额"
      :business-type-label="submittedResult.categoryLabel"
      :scope-label="submittedResult.scopeLabel"
      payer-label="付款方 / 收入来源"
      :payer-name="submittedResult.payerName"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续登记"
      :show-create-another="!isResubmit"
      secondary-action-label="返回营业外收入列表"
      secondary-action-to="/资金账户?tab=non-operating-income"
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
        title="草稿恢复后已按最新账户核对日复检，请确认后再提交"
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
        title="二、收入归属、分类与金额"
        :bordered="true"
      >
        <div class="fund-receipt-form__grid">
          <div class="fund-receipt-form__field">
            <label>归属项目（留空视为公司日常）</label>
            <t-select
              v-model="form.projectId"
              :options="projectOptions"
              filterable
              placeholder="选择所属项目或公司日常"
              :disabled="submitting"
            />
          </div>

          <div class="fund-receipt-form__field">
            <label>营业外收入分类（必填）</label>
            <t-select
              v-model="form.incomeCategory"
              :options="categoryOptions"
              placeholder="请选择收入分类"
              :disabled="submitting"
            />
          </div>

          <div class="fund-receipt-form__field">
            <label>付款方 / 收入来源名称（必填）</label>
            <t-input
              v-model="form.payerName"
              placeholder="例如：XX 物资回收站、XX 保险公司"
              :disabled="submitting"
            />
          </div>

          <div class="fund-receipt-form__field">
            <label>实收金额（元，必填，最多两位小数）</label>
            <JgMoneyInput
              v-model="form.amountYuan"
              unit="yuan"
              required
              placeholder="例如 12500.00"
              :disabled="submitting"
            />
          </div>
        </div>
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
            placeholder="请写明过磅单号、保险理赔单号、银行回单号或现金收据编号"
            :disabled="submitting"
          />
        </div>

        <div class="fund-receipt-form__field">
          <label>凭证附件（可选，图片或 PDF）</label>
          <DurableFilePicker
            ref="evidencePickerRef"
            :model-value="stagedEvidenceFiles"
            :owner="auth.user?.id || 'non-operating-income'"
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
            placeholder="可补充项目现场变卖或理赔说明"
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
            placeholder="请输入本人登录密码以一步确认历史营业外收入补录"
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
        amount-label="实收金额"
        cancel-label="取消返回"
        draft-label="保存草稿"
        :show-draft="!isResubmit || (isEntityDraft && editCanEditDraft)"
        :primary-label="primaryActionLabel"
        :busy="submitting || savingEntityDraft"
        :draft-loading="isEntityDraft ? savingEntityDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="uploading || savingEntityDraft || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="uploading || savingEntityDraft || Boolean(openingPolicy.datePolicyError.value)"
        @cancel="router.push('/资金账户?tab=non-operating-income')"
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
