<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  COMPANY_POOL_RECEIPT_CATEGORY_OPTIONS,
  fetchCompanyPoolReceiptDetail,
  fetchCompanyPoolReceiptOptions,
  registerCompanyPoolReceipt,
  resubmitCompanyPoolReceipt,
  updateCompanyPoolReceiptDraft,
  uploadCompanyPoolReceiptEvidence,
  type CompanyPoolReceiptCategory,
  type CompanyPoolReceiptOptions,
  type CompanyPoolReceiptStatus
} from "../../api/company-pool-receipt.api";
import { formatUnknownApiError } from "../../api/error-message";
import type {
  FundReceiptEvidenceFile,
  FundReceiptOpeningTreatment
} from "../../api/fund-account-advance.api";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import { useAuthStore } from "../../auth/auth.store";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgFileUploader, {
  type JgFileUploadResult,
  type JgUploaderFileItem
} from "../../components/JgFileUploader.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgSubmitResult from "../../components/JgSubmitResult.vue";
import { useServerFormDraft } from "../../composables/useServerFormDraft";
import { toastSuccess } from "../../lib/feedback-toast";
import { notifySaveDraftAndStartNextResult } from "../../lib/form-draft-next";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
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

const editId = computed(() =>
  typeof route.params.id === "string" ? route.params.id : null
);
const isResubmit = computed(() => Boolean(editId.value));
const loading = ref(true);
const submitting = ref(false);
const loadError = ref("");
const submitError = ref("");

const editRevision = ref(1);
const editCode = ref("");
const editStatus = ref<CompanyPoolReceiptStatus>("returned");
const editStatusLabel = ref("");
const editCanEditDraft = ref(false);
const editCanResubmit = ref(false);
const savingEntityDraft = ref(false);
const isEntityDraft = computed(() => isResubmit.value && editStatus.value === "draft");
const isReadonlyResubmitBlocked = computed(
  () =>
    isResubmit.value &&
    !loading.value &&
    !loadError.value &&
    !editCanResubmit.value &&
    !editCanEditDraft.value
);
const canShowEditableForm = computed(
  () => !loading.value && !loadError.value && !isReadonlyResubmitBlocked.value
);
const pageTitle = computed(() => {
  if (isEntityDraft.value) {
    return editCode.value ? `编辑统筹资金入账草稿（${editCode.value}）` : "编辑统筹资金入账草稿";
  }
  if (isResubmit.value) {
    return editCode.value ? `修改重提统筹资金入账（${editCode.value}）` : "修改重提统筹资金入账";
  }
  return "系统外老项目回款 / 公司统筹自有资金入账";
});
const returnReasonBanner = ref("");
const options = ref<CompanyPoolReceiptOptions | null>(null);
const evidenceFile = ref<FundReceiptEvidenceFile | null>(null);
const evidenceUploaderItems = ref<JgUploaderFileItem[]>([]);
const uploading = computed(() =>
  evidenceUploaderItems.value.some((item) => item.uploadState === "uploading")
);

function toEvidenceUploaderItem(file: FundReceiptEvidenceFile): JgUploaderFileItem {
  return {
    id: file.id,
    fileId: file.id,
    fileName: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    uploadState: "uploaded"
  };
}

watch(
  evidenceFile,
  (next) => {
    if (!next) {
      if (evidenceUploaderItems.value.some((item) => Boolean(item.fileId))) {
        evidenceUploaderItems.value = [];
      }
      return;
    }
    if (evidenceUploaderItems.value.some((item) => item.fileId === next.id)) return;
    evidenceUploaderItems.value = [toEvidenceUploaderItem(next)];
  },
  { immediate: true }
);
const draftRecheckWarnings = ref<string[]>([]);
const submittedResult = ref<{
  code: string;
  statusLabel: string;
  statusTone: "success" | "primary";
  title: string;
  subtitle: string;
  amountText: string;
  scopeLabel: string;
  payerName: string;
  sourceLabel: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);

const form = reactive({
  scopeKey: "",
  receivedOn: chinaDateOnly(),
  openingTreatment: "post_opening_add" as FundReceiptOpeningTreatment,
  receiptCategory: "legacy_project_collection" as CompanyPoolReceiptCategory,
  sourceLabel: "",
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
    receiptCategory: form.receiptCategory,
    sourceLabel: form.sourceLabel,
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
  (options.value?.accounts ?? []).map((acc) => ({
    label: `${acc.name}（最近核对 ${acc.asOfDate}）`,
    value: acc.scopeKey
  }))
);

const selectedAccountMeta = computed(
  () =>
    options.value?.accounts.find((item) => item.scopeKey === form.scopeKey) ??
    null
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

const allowPostOpeningOnResubmit = computed(
  () => selectedAccountMeta.value?.kind === "company"
);

const openingPolicy = useFundAccountOpeningTreatment({
  account: selectedAccount,
  receivedOn: receivedOnRef,
  openingTreatment: openingTreatmentRef,
  isResubmit,
  allowPostOpeningOnResubmit,
  receiptLabel: "统筹资金入账"
});

const categoryOptions = computed(() =>
  options.value?.receiptCategories?.length
    ? options.value.receiptCategories
    : COMPANY_POOL_RECEIPT_CATEGORY_OPTIONS
);

const requiresPasswordNow = computed(() => {
  if (isResubmit.value || !selectedAccountMeta.value) return false;
  return form.openingTreatment === "post_opening_add"
    ? selectedAccountMeta.value.requiresPasswordForPostOpening
    : selectedAccountMeta.value.requiresPasswordForHistorical;
});

const willDirectConfirm = computed(() => {
  if (isResubmit.value || !selectedAccountMeta.value) return false;
  return form.openingTreatment === "post_opening_add"
    ? selectedAccountMeta.value.directConfirmForPostOpening
    : selectedAccountMeta.value.directConfirmForHistorical;
});

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!form.scopeKey) items.push("入账资金账户");
  if (!form.receivedOn) items.push("实际到账日期");
  if (!form.sourceLabel.trim()) items.push("老项目名称或资金说明");
  if (!form.payerName.trim()) items.push("付款方名称");
  if (!form.amountYuan.trim()) items.push("入账金额（元）");
  if (!form.evidenceReference.trim()) items.push("实际到账核对文字依据");
  if (requiresPasswordNow.value && !form.confirmationPassword.trim()) {
    items.push("本人登录密码");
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
      : willDirectConfirm.value
        ? "密码确认并一步生效入账"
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
  formKey: "company_pool_receipt",
  schemaVersion: 1,
  enabled: draftEnabled,
  autoRestoreFromRoute: false,
  isSubmitting: submitting,
  getSnapshot: () => {
    const accountName = selectedAccountMeta.value?.name ?? "";
    const label = form.sourceLabel.trim() || form.payerName.trim();
    const titleBase = accountName ? `${accountName} · 统筹资金入账` : "统筹资金入账";
    return {
      title: label ? `${titleBase}（${label}）` : titleBase,
      amountText: formatDraftAmountText(form.amountYuan),
      scopeKey: form.scopeKey || null,
      payload: {
        scopeKey: form.scopeKey,
        receivedOn: form.receivedOn,
        openingTreatment: form.openingTreatment,
        receiptCategory: form.receiptCategory,
        sourceLabel: form.sourceLabel,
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
      if (accounts.some((acc) => acc.scopeKey === savedScopeKey)) {
        form.scopeKey = savedScopeKey;
      } else {
        form.scopeKey = "";
        warnings.push("原草稿所选入账资金账户已失效或不在当前可用列表，请重新选择账户");
      }
    } else {
      form.scopeKey = "";
    }

    const savedCategory = readDraftString(data, "receiptCategory", "legacy_project_collection");
    if (categoryOptions.value.some((opt) => opt.value === savedCategory)) {
      form.receiptCategory = savedCategory as CompanyPoolReceiptCategory;
    } else {
      form.receiptCategory = "legacy_project_collection";
      warnings.push("原草稿所选收款类别已调整，请重新确认收款类别");
    }

    form.receivedOn = readDraftString(data, "receivedOn", chinaDateOnly());
    form.sourceLabel = readDraftString(data, "sourceLabel");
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
        `原草稿保存时的余额口径为「${formatReceiptOpeningTreatmentLabel(savedTreatment)}」，因账户最近余额核对日（${currentAsOfDate ?? "未登记"}）推进或权限变化，已自动调整为「${formatReceiptOpeningTreatmentLabel(form.openingTreatment)}」，请核对后再提交`
      );
    } else if (savedAnchorAsOfDate && currentAsOfDate && savedAnchorAsOfDate !== currentAsOfDate) {
      warnings.push(
        `入账账户最近余额核对日已由 ${savedAnchorAsOfDate} 更新为 ${currentAsOfDate}，请复核到账日期与余额口径`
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
    options.value = await fetchCompanyPoolReceiptOptions();
  } catch (failure) {
    refreshError = formatUnknownApiError(failure, "刷新最新统筹资金账户选项失败，请重试");
  }
  const accounts = options.value?.accounts ?? [];
  if (preservedScopeKey && accounts.some((acc) => acc.scopeKey === preservedScopeKey)) {
    form.scopeKey = preservedScopeKey;
  } else if (accounts.length > 0) {
    form.scopeKey = accounts[0]!.scopeKey;
  } else {
    form.scopeKey = "";
  }
  form.receivedOn = chinaDateOnly();
  form.openingTreatment = selectedAccount.value?.allowedOpeningTreatments?.includes("post_opening_add")
    ? "post_opening_add"
    : "included_in_opening";
  form.receiptCategory = "legacy_project_collection";
  form.sourceLabel = "";
  form.payerName = "";
  form.amountYuan = "";
  form.evidenceReference = "";
  form.note = "";
  form.confirmationPassword = "";
  form.idempotencyKey = crypto.randomUUID();
  evidenceFile.value = null;
  evidenceUploaderItems.value = [];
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

async function uploadCompanyPoolReceiptEvidenceWithCapability(
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchCompanyPoolReceiptOptions();
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前岗位无权上传统筹资金入账凭证");
  return uploadCompanyPoolReceiptEvidence(file, idempotencyKey);
}

async function registerCompanyPoolReceiptWithCapability(
  payload: Parameters<typeof registerCompanyPoolReceipt>[0]
) {
  const capability = await fetchCompanyPoolReceiptOptions();
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前岗位无权办理统筹资金入账登记");
  return registerCompanyPoolReceipt(payload);
}

async function updateCompanyPoolReceiptDraftWithCapability(
  id: string,
  payload: Parameters<typeof updateCompanyPoolReceiptDraft>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许编辑草稿");
  return updateCompanyPoolReceiptDraft(id, payload);
}

async function resubmitCompanyPoolReceiptWithCapability(
  id: string,
  payload: Parameters<typeof resubmitCompanyPoolReceipt>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitCompanyPoolReceipt(id, payload);
}

async function uploadCompanyPoolEvidenceForUploader(
  file: File,
  context: { idempotencyKey: string }
): Promise<JgFileUploadResult> {
  submitError.value = "";
  const uploaded = await uploadCompanyPoolReceiptEvidenceWithCapability(
    file,
    context.idempotencyKey
  );
  toastSuccess("凭证附件上传成功");
  return {
    fileId: uploaded.id,
    fileName: uploaded.originalName,
    mimeType: uploaded.mimeType,
    sizeBytes: uploaded.sizeBytes
  };
}

function handleEvidenceUploaderChange(items: JgUploaderFileItem[]) {
  evidenceUploaderItems.value = items;
  const uploaded = items.find((item) => item.fileId && item.uploadState !== "failed");
  if (uploaded?.fileId) {
    evidenceFile.value = {
      id: uploaded.fileId,
      originalName: uploaded.fileName,
      mimeType: uploaded.mimeType ?? "application/octet-stream",
      sizeBytes: uploaded.sizeBytes ?? 0
    };
  } else {
    evidenceFile.value = null;
  }
}

function formatCentsToPlainYuan(amountCents: string, fallbackYuan: string): string {
  if (/^\d+$/u.test(amountCents)) {
    const cents = BigInt(amountCents);
    return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
  }
  return fallbackYuan;
}

async function saveEntityDraft() {
  if (!isEntityDraft.value || !editId.value) return;
  submitError.value = "";
  if (!form.scopeKey) {
    submitError.value = "请选择入账资金账户";
    return;
  }
  if (!form.sourceLabel.trim()) {
    submitError.value = "请填写老项目名称或资金说明";
    return;
  }
  if (!form.payerName.trim()) {
    submitError.value = "请填写付款方名称";
    return;
  }
  if (!form.amountYuan.trim()) {
    submitError.value = "请填写入账金额";
    return;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写实际到账核对依据说明";
    return;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return;
  }

  savingEntityDraft.value = true;
  try {
    const updated = await updateCompanyPoolReceiptDraftWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      scopeKey: form.scopeKey,
      openingTreatment: form.openingTreatment,
      receiptCategory: form.receiptCategory,
      sourceLabel: form.sourceLabel.trim(),
      payerName: form.payerName.trim(),
      amountYuan: form.amountYuan.trim(),
      receivedOn: form.receivedOn,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null
    });
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    editCanEditDraft.value = Boolean(updated.canEditDraft);
    initialFormSnapshot.value = serializeFormSnapshot();
    broadcastWorkItemsMutated(auth.user?.id, `/company-pool-receipts/${updated.id}/draft`);
    toastSuccess("草稿已保存");
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "统筹资金入账草稿保存失败");
  } finally {
    savingEntityDraft.value = false;
  }
}

async function submit() {
  submitError.value = "";
  if (!form.scopeKey) {
    submitError.value = "请选择入账资金账户";
    return;
  }
  if (!form.sourceLabel.trim()) {
    submitError.value = "请填写老项目名称或资金说明";
    return;
  }
  if (!form.payerName.trim()) {
    submitError.value = "请填写付款方名称";
    return;
  }
  if (!form.amountYuan.trim()) {
    submitError.value = "请填写入账金额";
    return;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写实际到账核对依据说明";
    return;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return;
  }
  if (requiresPasswordNow.value && !form.confirmationPassword.trim()) {
    submitError.value = "一步生效统筹资金入账必须输入本人登录密码二次确认";
    return;
  }

  submitting.value = true;
  try {
    if (isResubmit.value && editId.value) {
      const updated = await resubmitCompanyPoolReceiptWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        scopeKey: form.scopeKey,
        openingTreatment: form.openingTreatment,
        receiptCategory: form.receiptCategory,
        sourceLabel: form.sourceLabel.trim(),
        payerName: form.payerName.trim(),
        amountYuan: form.amountYuan.trim(),
        receivedOn: form.receivedOn,
        evidenceReference: form.evidenceReference.trim(),
        evidenceFileId: evidenceFile.value?.id ?? null,
        note: form.note.trim() || null
      });
      unsavedGuard.markSubmitted();
      broadcastWorkItemsMutated(auth.user?.id, `/company-pool-receipts/${updated.id}/resubmit`);
      toastSuccess("已修改并重新提交财务主管复核");
      submittedResult.value = {
        code: updated.code,
        statusLabel: "待财务复核",
        statusTone: "primary",
        title: "统筹资金入账已重新提交复核",
        subtitle: "已提交财务主管复核，审核确认后正式进入公司统筹资金池；可前往详情页查看复核进度。",
        amountText: formatLedgerMoney(form.amountYuan.trim()),
        scopeLabel: selectedAccountMeta.value?.name ?? "",
        payerName: form.payerName.trim(),
        sourceLabel: form.sourceLabel.trim(),
        approvalRoute: ["修改重提", "财务主管复核确认"],
        smsTimingHint: "本单据已进入待财务主管复核队列，财务主管可在资金账户台账办理复核；可点击下方「查看单据详情」查阅。",
        detailPath: `/资金账户/统筹资金入账/${encodeURIComponent(updated.id)}`
      };
      return;
    }

    const res = await registerCompanyPoolReceiptWithCapability({
      scopeKey: form.scopeKey,
      expectedRegistrationId:
        form.openingTreatment === "post_opening_add"
          ? selectedAccountMeta.value?.currentRegistrationId
          : undefined,
      openingTreatment: form.openingTreatment,
      receiptCategory: form.receiptCategory,
      sourceLabel: form.sourceLabel.trim(),
      payerName: form.payerName.trim(),
      amountYuan: form.amountYuan.trim(),
      receivedOn: form.receivedOn,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null,
      confirmationPassword: form.confirmationPassword.trim() || undefined,
      idempotencyKey: form.idempotencyKey
    });
    form.confirmationPassword = "";
    await formDraft.consumeDraft();
    unsavedGuard.markSubmitted();
    const confirmed = res.status === "confirmed";
    toastSuccess(
      confirmed
        ? "统筹资金入账已生效（已进入公司统筹资金池）"
        : "统筹资金入账已提交，待财务主管复核"
    );
    submittedResult.value = {
      code: res.code,
      statusLabel: confirmed ? "已生效" : "待财务复核",
      statusTone: confirmed ? "success" : "primary",
      title: confirmed ? "统筹资金入账已生效" : "统筹资金入账已提交复核",
      subtitle: confirmed
        ? "资金已进入公司统筹资金池，目标账户余额与资金明细账已同步更新。"
        : "已提交财务主管复核，审核确认后正式生效入账；您可在详情页跟进复核进度。",
      amountText: formatLedgerMoney(form.amountYuan.trim()),
      scopeLabel: selectedAccountMeta.value?.name ?? "",
      payerName: form.payerName.trim(),
      sourceLabel: form.sourceLabel.trim(),
      approvalRoute: confirmed ? [] : ["制单提交", "财务主管复核确认"],
      smsTimingHint: confirmed
        ? "本单据已直接生效入账，无需等待审批短信通知；可点击下方「查看单据详情」查阅归档凭证。"
        : "本单据已进入待财务主管复核队列，财务主管可在资金账户台账办理复核；可点击下方「查看单据详情」跟进进度。",
      detailPath: `/资金账户/统筹资金入账/${encodeURIComponent(res.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "统筹资金入账提交失败");
  } finally {
    submitting.value = false;
  }
}

async function initPage() {
  loading.value = true;
  loadError.value = "";
  try {
    options.value = await fetchCompanyPoolReceiptOptions();
    if (isResubmit.value && editId.value) {
      const detail = await fetchCompanyPoolReceiptDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      editStatus.value = detail.status;
      editStatusLabel.value = detail.statusLabel ?? "";
      editCanEditDraft.value = Boolean(detail.canEditDraft);
      editCanResubmit.value = Boolean(detail.canResubmit);
      returnReasonBanner.value = detail.returnReason ?? "";
      form.scopeKey = detail.scopeKey;
      form.receivedOn = detail.receivedOn;
      form.openingTreatment = detail.openingTreatment;
      form.receiptCategory = detail.receiptCategory;
      form.sourceLabel = detail.sourceLabel;
      form.payerName = detail.payerName;
      form.amountYuan = formatCentsToPlainYuan(detail.amountCents, detail.amountYuan);
      form.evidenceReference = detail.evidenceReference;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
      await nextTick();
      initialFormSnapshot.value = serializeFormSnapshot();
    } else {
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        const qScope = readSingleRouteQuery(route.query, "scopeKey");
        if (
          qScope &&
          options.value.accounts.some((acc) => acc.scopeKey === qScope)
        ) {
          form.scopeKey = qScope;
        } else if (options.value.accounts.length > 0) {
          form.scopeKey = options.value.accounts[0].scopeKey;
        }
        formDraft.markBaseline();
      }
    }
  } catch (failure) {
    loadError.value = formatUnknownApiError(
      failure,
      "读取统筹资金入账选项失败"
    );
  } finally {
    loading.value = false;
  }
}

onMounted(initPage);

watch(
  () => readSingleRouteQuery(route.query, "draftId"),
  (queryDraftId) => {
    if (loading.value || isResubmit.value || !queryDraftId) return;
    if (queryDraftId === formDraft.draftId.value) return;
    void formDraft.restoreFromDraftId(queryDraftId);
  }
);
</script>

<template>
  <JgActionPageShell
    :title="pageTitle"
    subtitle="核对日后实收实时增加目标账户余额并形成公司统筹资金池批次（全站合同款/报销/零星采购全可用）；绝不产生外部借款待还本金，绝不计入系统内新项目利润。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? submittedResult.statusLabel : ''"
    :status-tone="submittedResult ? submittedResult.statusTone : 'default'"
    back-label="返回资金账户"
    :busy="submitting || savingEntityDraft"
    :sticky-footer="!submittedResult && canShowEditableForm"
    @back="router.push('/资金账户?tab=company-pool-receipts')"
  >
    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-text="submittedResult.amountText"
      amount-label="入账金额"
      business-type-label="统筹资金入账"
      :scope-label="submittedResult.scopeLabel"
      payer-label="付款方"
      :payer-name="submittedResult.payerName"
      payee-label="资金说明"
      :payee-name="submittedResult.sourceLabel"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续登记"
      :show-create-another="!isResubmit"
      secondary-action-label="返回资金账户"
      secondary-action-to="/资金账户?tab=company-pool-receipts"
      @create-another="handleCreateAnother"
    />

    <template v-else>
    <t-alert
      v-if="isEntityDraft"
      theme="info"
      class="section-alert"
      title="当前处于草稿编辑状态"
      message="您可随时点击「保存草稿」暂存本次修改，或确认无误后点击「重新提交复核」提交财务主管复核。"
    />
    <t-alert
      v-if="!isEntityDraft && returnReasonBanner"
      theme="warning"
      class="section-alert"
      :message="`退回原因：${returnReasonBanner}`"
    />
    <t-alert
      v-if="loadError"
      theme="error"
      class="section-alert"
      :message="loadError"
    >
      <template #operation>
        <t-button
          size="small"
          variant="outline"
          @click="initPage"
        >
          重试
        </t-button>
      </template>
    </t-alert>
    <t-alert
      v-if="isReadonlyResubmitBlocked"
      theme="warning"
      class="section-alert"
      title="当前单据不可修改或重新提交"
      :message="
        editStatusLabel
          ? `该笔统筹资金入账当前状态为「${editStatusLabel}」，或当前岗位无编辑/重提权限，已自动切换为只读提示。`
          : '该笔统筹资金入账当前状态或岗位不允许修改重提，请前往详情页查看最新状态。'
      "
    >
      <template #operation>
        <t-button
          v-if="editId"
          size="small"
          variant="outline"
          @click="router.push(`/资金账户/统筹资金入账/${encodeURIComponent(editId)}`)"
        >
          前往查看详情
        </t-button>
      </template>
    </t-alert>
    <t-alert v-if="submitError" theme="error" class="section-alert" :message="submitError" />

    <t-loading :loading="loading">
      <JgFormDraftBar
        v-if="!loading && !loadError && !isResubmit"
        :draft="formDraft"
        :disabled="submitting || uploading"
        class="section-alert"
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
        class="section-alert"
        title="草稿恢复后已按最新账户核对日复检，请确认后再提交"
        :message="draftRecheckWarnings.join('；')"
      />
      <t-card v-if="!loadError && !isReadonlyResubmitBlocked" :bordered="true">
        <t-form label-align="top" @submit="submit">
          <div class="form-grid">
            <t-form-item label="入账资金账户" required>
              <t-select
                v-model="form.scopeKey"
                :options="accountOptions"
                placeholder="请选择入账资金账户（公共现金或我方公司账户）"
              />
              <div v-if="selectedAccountMeta" class="field-hint">
                当前核对余额：{{
                  selectedAccountMeta.balanceYuan !== null
                    ? formatLedgerMoney(selectedAccountMeta.balanceYuan)
                    : "余额待核对"
                }}（基准日 {{ selectedAccountMeta.asOfDate }}）
              </div>
            </t-form-item>

            <t-form-item label="收款类别" required>
              <t-select
                v-model="form.receiptCategory"
                :options="categoryOptions"
              />
            </t-form-item>

            <t-form-item label="实际到账日期" required>
              <t-date-picker
                v-model="form.receivedOn"
                value-type="YYYY-MM-DD"
                format="YYYY-MM-DD"
                class="full-width"
              />
            </t-form-item>

            <t-form-item label="余额口径（系统按核对基准日自动防错）" required>
              <t-radio-group v-model="form.openingTreatment">
                <t-radio-button
                  value="post_opening_add"
                  :disabled="openingPolicy.postOpeningDisabled.value"
                >
                  核对后实收（增加余额入统筹池）
                </t-radio-button>
                <t-radio-button
                  value="included_in_opening"
                  :disabled="openingPolicy.includedInOpeningDisabled.value"
                >
                  已含当前核对余额（不动余额）
                </t-radio-button>
              </t-radio-group>
            </t-form-item>
          </div>

          <t-alert
            v-if="openingPolicy.datePolicyError.value"
            theme="error"
            class="section-alert"
            :message="openingPolicy.datePolicyError.value"
          />
          <t-alert
            v-else-if="openingPolicy.sameDayReminder.value"
            theme="warning"
            class="section-alert"
            :message="openingPolicy.sameDayReminder.value"
          />

          <div class="form-grid">
            <t-form-item label="老项目名称或资金说明" required>
              <t-input
                v-model="form.sourceLabel"
                placeholder="例如：2020年老公路项目尾款回款 / 老板自有资金统筹注入"
                :maxlength="160"
              />
            </t-form-item>

            <t-form-item label="付款方名称" required>
              <t-input
                v-model="form.payerName"
                placeholder="请输入实际打款单位或个人名称"
                :maxlength="120"
              />
            </t-form-item>

            <t-form-item label="入账金额（元）" required>
              <JgMoneyInput
                v-model="form.amountYuan"
                unit="yuan"
                required
                placeholder="请输入正数金额，最多两位小数"
              />
            </t-form-item>
          </div>

          <t-form-item label="实际到账核对文字依据" required>
            <t-textarea
              v-model="form.evidenceReference"
              :autosize="{ minRows: 2, maxRows: 4 }"
              placeholder="请填写银行回单号、现金交接单据号或入账核对说明"
              :maxlength="500"
            />
          </t-form-item>

          <t-form-item label="凭证附件（选传，私有加密存储）">
            <JgFileUploader
              :model-value="evidenceUploaderItems"
              variant="compact"
              :max="1"
              accept=".pdf,.png,.jpg,.jpeg,.webp"
              :max-bytes="20 * 1024 * 1024"
              :disabled="submitting"
              :upload="uploadCompanyPoolEvidenceForUploader"
              preview-reason="统筹资金入账凭证附件在线预览"
              download-reason="统筹资金入账凭证附件下载"
              @update:model-value="handleEvidenceUploaderChange"
            />
          </t-form-item>

          <t-form-item label="备注说明（选填）">
            <t-textarea
              v-model="form.note"
              :autosize="{ minRows: 2, maxRows: 4 }"
              :maxlength="1000"
            />
          </t-form-item>

          <t-form-item
            v-if="requiresPasswordNow"
            label="本人登录密码（一步生效入账须二次确认）"
            required
          >
            <t-input
              v-model="form.confirmationPassword"
              type="password"
              autocomplete="current-password"
              placeholder="请输入您的登录密码"
              data-testid="company-pool-password-input"
            />
          </t-form-item>

        </t-form>
      </t-card>
    </t-loading>
    </template>

    <template
      v-if="!submittedResult && canShowEditableForm"
      #footer
    >
      <JgFormActionBar
        :missing-count="missingRequiredItems.length"
        :missing-items="missingRequiredItems"
        :amount-text="actionBarAmountText"
        amount-label="入账金额"
        cancel-label="取消"
        draft-label="保存草稿"
        :show-draft="!isResubmit || (isEntityDraft && editCanEditDraft)"
        :primary-label="primaryActionLabel"
        :busy="submitting || savingEntityDraft"
        :draft-loading="isEntityDraft ? savingEntityDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="uploading || savingEntityDraft || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="uploading || savingEntityDraft || Boolean(openingPolicy.datePolicyError.value)"
        data-testid="company-pool-submit-btn"
        @cancel="router.push('/资金账户?tab=company-pool-receipts')"
        @save-draft="handleActionBarSaveDraft"
        @submit="submit"
      />
    </template>
  </JgActionPageShell>
</template>

<style scoped>
.section-alert {
  margin-bottom: var(--jg-space-md);
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
}
.full-width {
  width: 100%;
}
.field-hint {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
</style>
