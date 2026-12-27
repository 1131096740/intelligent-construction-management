<script setup lang="ts">
import { chinaDateOnly, normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { formatUnknownApiError } from "../../api/error-message";
import {
  cancelLoanBilateralOffset,
  createLoanBilateralOffset,
  fetchLoanBilateralOffsetDetail,
  fetchLoanBilateralOffsetOptions,
  resubmitLoanBilateralOffset,
  saveLoanBilateralOffsetDraft,
  uploadLoanBilateralOffsetEvidenceFile,
  type CreateLoanBilateralOffsetInput,
  type LoanBilateralOffsetCandidate,
  type LoanBilateralOffsetOptionsResponse,
  type OutboundLoanFiveState,
  type OutboundLoanPrivateFile,
  type ResubmitLoanBilateralOffsetInput,
  type SaveLoanBilateralOffsetDraftInput
} from "../../api/outbound-loan.api";
import { useAuthStore } from "../../auth/auth.store";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgSubmitResult from "../../components/JgSubmitResult.vue";
import { useServerFormDraft } from "../../composables/useServerFormDraft";
import { toastSuccess } from "../../lib/feedback-toast";
import { notifySaveDraftAndStartNextResult } from "../../lib/form-draft-next";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import {
  extractDraftAttachmentMeta,
  formatDraftAmountText,
  readDraftString
} from "../../lib/form-draft-helpers";
import {
  borrowerKindLabel,
  formatLoanLedgerYuan,
  isPositiveYuan,
  parseYuanTenThousandths
} from "./loan-ledger.helpers";
import {
  bilateralDirectionLabel,
  computeBilateralPostOffsetPreview
} from "./components/LoanBilateralOffsetHelpers";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const evidencePickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const stagedEvidenceFiles = ref<UploadFile[]>([]);
const evidencePickerScope = `loan-bilateral-offset:${crypto.randomUUID()}`;
const runAttachmentMutation = async (task: () => Promise<void>) => {
  await task();
};

const editId = computed(() => (typeof route.params.id === "string" ? route.params.id : null));
const isResubmit = computed(() => Boolean(editId.value));

const loading = ref(true);
const submitting = ref(false);
const savingEntityDraft = ref(false);
const uploading = ref(false);
const loadError = ref("");
const submitError = ref("");
const queryPreselectWarning = ref("");
const submittedResult = ref<{
  code: string;
  statusLabel: string;
  statusTone: "success" | "primary";
  title: string;
  subtitle: string;
  amountText: string;
  counterpartyName: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);

const editRevision = ref(1);
const editCode = ref("");
const editStatus = ref<OutboundLoanFiveState | null>(null);
const isEntityDraft = computed(() => isResubmit.value && editStatus.value === "draft");
const returnReasonBanner = ref("");
const editCounterpartyName = ref("");
const editCounterpartyFallbackCandidate = ref<LoanBilateralOffsetCandidate | null>(null);
const initialEvidenceFileId = ref<string | null>(null);
const evidenceFile = ref<OutboundLoanPrivateFile | null>(null);
const options = ref<LoanBilateralOffsetOptionsResponse | null>(null);
const draftRecheckWarnings = ref<string[]>([]);

const form = reactive({
  counterpartyKey: "",
  offsetOn: chinaDateOnly(),
  amountYuan: "",
  basisText: "",
  note: "",
  confirmationPassword: "",
  idempotencyKey: crypto.randomUUID()
});

const initialFormState = ref("");
function serializeFormState(): string {
  return JSON.stringify({
    counterpartyKey: form.counterpartyKey,
    offsetOn: form.offsetOn,
    amountYuan: form.amountYuan,
    basisText: form.basisText,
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

const eligibleCandidates = computed(() =>
  (options.value?.candidates ?? []).filter(
    (item) =>
      isPositiveYuan(item.outboundNetRemainingYuan) &&
      isPositiveYuan(item.inboundAvailableForOffsetYuan) &&
      isPositiveYuan(item.maxOffsetYuan)
  )
);

const candidateSelectOptions = computed(() => {
  const base = eligibleCandidates.value.map((item) => ({
    value: item.counterpartyKey,
    label: `${item.counterpartyName}（${borrowerKindLabel(item.counterpartyKind)} · 可互抵上限 ${formatLoanLedgerYuan(item.maxOffsetYuan)}）`
  }));
  const fallback = editCounterpartyFallbackCandidate.value;
  if (
    isResubmit.value &&
    fallback &&
    !eligibleCandidates.value.some((item) => item.counterpartyKey === fallback.counterpartyKey)
  ) {
    base.unshift({
      value: fallback.counterpartyKey,
      label: `${fallback.counterpartyName}（${borrowerKindLabel(fallback.counterpartyKind)} · 原已选对象 · 可互抵上限 ${formatLoanLedgerYuan(fallback.maxOffsetYuan)}）`
    });
  }
  return base;
});

const selectedCandidate = computed<LoanBilateralOffsetCandidate | null>(() => {
  const key = form.counterpartyKey.trim();
  if (!key) return null;
  const matched = eligibleCandidates.value.find((item) => item.counterpartyKey === key);
  if (matched) return matched;
  if (
    isResubmit.value &&
    editCounterpartyFallbackCandidate.value?.counterpartyKey === key
  ) {
    return editCounterpartyFallbackCandidate.value;
  }
  return null;
});

const canDirectConfirm = computed(
  () => !isResubmit.value && Boolean(options.value?.actorPermissions.canDirectConfirm)
);

const hasRouteDraftId = computed(() => Boolean(readSingleRouteQuery(route.query, "draftId")));

const draftEnabled = computed(() => !isResubmit.value);
const formDraft = useServerFormDraft({
  formKey: "loan_bilateral_offset",
  schemaVersion: 1,
  enabled: draftEnabled,
  autoRestoreFromRoute: false,
  isSubmitting: submitting,
  getSnapshot: () => {
    const partyName = selectedCandidate.value?.counterpartyName ?? "";
    const titleBase = "双方欠款互抵";
    return {
      title: partyName ? `${titleBase}（${partyName}）` : titleBase,
      amountText: formatDraftAmountText(form.amountYuan),
      payload: {
        counterpartyKey: form.counterpartyKey,
        offsetOn: form.offsetOn,
        amountYuan: form.amountYuan,
        basisText: form.basisText,
        note: form.note
      },
      attachments: evidenceFile.value
        ? [{ slotKey: "evidence", fileId: evidenceFile.value.id }]
        : []
    };
  },
  applyDraft: async (draft) => {
    const data = draft.payload ?? {};
    const warnings: string[] = [];

    const savedCounterpartyKey = readDraftString(data, "counterpartyKey");
    if (savedCounterpartyKey) {
      if (eligibleCandidates.value.some((item) => item.counterpartyKey === savedCounterpartyKey)) {
        form.counterpartyKey = savedCounterpartyKey;
      } else {
        form.counterpartyKey = "";
        warnings.push(
          "原草稿所选往来对象当前已不再满足双边同时存在可抵扣余额条件（可能已结清或被在途申请占用），请重新选择往来对象"
        );
      }
    } else {
      form.counterpartyKey = "";
    }

    form.offsetOn = readDraftString(
      data,
      "offsetOn",
      options.value?.defaultOffsetOn || chinaDateOnly()
    );
    form.amountYuan = readDraftString(data, "amountYuan");
    form.basisText = readDraftString(data, "basisText");
    form.note = readDraftString(data, "note");
    form.confirmationPassword = "";
    evidenceFile.value = extractDraftAttachmentMeta(draft.attachments, "evidence");

    await nextTick();

    if (postOffsetPreview.value?.exceedsMaxOffset && selectedCandidate.value) {
      warnings.push(
        `草稿填写的互抵金额超过当前最新可互抵上限（${formatLoanLedgerYuan(selectedCandidate.value.maxOffsetYuan)}），请核对并调整金额`
      );
    }
    if (isFutureOffsetDate.value) {
      warnings.push("草稿中的互抵日期晚于今日，请核对真实互抵日期");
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
  let refreshError = "";
  try {
    options.value = await fetchLoanBilateralOffsetOptions();
  } catch (failure) {
    refreshError = formatUnknownApiError(failure, "刷新最新双边可互抵对象与额度失败，请重试");
  }
  form.counterpartyKey =
    eligibleCandidates.value.length === 1 ? eligibleCandidates.value[0]!.counterpartyKey : "";
  form.offsetOn = options.value?.defaultOffsetOn || chinaDateOnly();
  form.amountYuan = "";
  form.basisText = "";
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

const normalizedPositiveAmount = computed<string | null>(() => {
  const raw = form.amountYuan.trim();
  if (!raw) return null;
  try {
    const normalized = normalizeBusinessAmount(raw);
    return normalized && normalized !== "0.0000" ? normalized : null;
  } catch {
    return null;
  }
});

const isFutureOffsetDate = computed(() => {
  const raw = form.offsetOn.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(raw)) return false;
  return raw > chinaDateOnly();
});

const postOffsetPreview = computed(() =>
  computeBilateralPostOffsetPreview(selectedCandidate.value, form.amountYuan)
);

const canSubmitForm = computed(() => {
  if (uploading.value || submitting.value || savingEntityDraft.value) return false;
  if (!selectedCandidate.value) return false;
  if (isFutureOffsetDate.value) return false;
  if (postOffsetPreview.value?.exceedsMaxOffset) return false;
  return true;
});

const showFooterActionBar = computed(
  () =>
    !submittedResult.value &&
    !loading.value &&
    !loadError.value &&
    (isResubmit.value ||
      eligibleCandidates.value.length > 0 ||
      Boolean(formDraft.draftId.value) ||
      hasRouteDraftId.value)
);

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!form.counterpartyKey.trim() || !selectedCandidate.value) items.push("可互抵往来对象");
  if (!form.offsetOn.trim()) items.push("互抵日期");
  if (!normalizedPositiveAmount.value) items.push("本次互抵金额");
  if (!form.basisText.trim()) items.push("双方互抵依据");
  if (canDirectConfirm.value && !form.confirmationPassword.trim()) {
    items.push("本人登录密码二次确认");
  }
  return items;
});

const actionBarAmountText = computed(() =>
  form.amountYuan.trim() ? formatLoanLedgerYuan(form.amountYuan.trim()) : undefined
);

const primaryActionLabel = computed(() =>
  isResubmit.value
    ? "保存并重新提交财务主管复核"
    : canDirectConfirm.value
      ? "确认互抵并立即生效"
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

function handleBack() {
  if (isResubmit.value && editId.value) {
    void router.push(`/借款总台账/双向互抵/${encodeURIComponent(editId.value)}`);
    return;
  }
  void router.push("/借款总台账");
}

function fillMaxOffsetAmount() {
  if (!selectedCandidate.value) return;
  form.amountYuan = selectedCandidate.value.maxOffsetYuan;
}

async function uploadDirectBilateralEvidenceWithCapability(file: File, idempotencyKey: string) {
  const capability = await fetchLoanBilateralOffsetOptions();
  const operationAllowed = capability.actorPermissions.canDirectConfirm;
  if (!operationAllowed) throw new Error("当前岗位无权上传双向互抵确认单附件");
  return uploadLoanBilateralOffsetEvidenceFile(file, idempotencyKey);
}

async function uploadReviewBilateralEvidenceWithCapability(file: File, idempotencyKey: string) {
  const capability = await fetchLoanBilateralOffsetOptions();
  const operationAllowed = capability.actorPermissions.canSubmitForReview;
  if (!operationAllowed) throw new Error("仅财务主管或出纳可上传双向互抵确认单附件");
  return uploadLoanBilateralOffsetEvidenceFile(file, idempotencyKey);
}

async function createDirectBilateralOffsetWithCapability(payload: CreateLoanBilateralOffsetInput) {
  const capability = await fetchLoanBilateralOffsetOptions();
  const operationAllowed = capability.actorPermissions.canDirectConfirm;
  if (!operationAllowed) throw new Error("当前岗位无权直接生效同人双向显式互抵");
  return createLoanBilateralOffset(payload);
}

async function createReviewBilateralOffsetWithCapability(payload: CreateLoanBilateralOffsetInput) {
  const capability = await fetchLoanBilateralOffsetOptions();
  const operationAllowed = capability.actorPermissions.canSubmitForReview;
  if (!operationAllowed) throw new Error("当前岗位无权发起同人双向显式互抵");
  return createLoanBilateralOffset(payload);
}

async function saveBilateralOffsetDraftWithCapability(
  id: string,
  payload: SaveLoanBilateralOffsetDraftInput
) {
  const capability = await fetchLoanBilateralOffsetDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许保存草稿");
  return saveLoanBilateralOffsetDraft(id, payload);
}

async function cancelBilateralOffsetDraftWithCapability(id: string, expectedRevision: number) {
  const capability = await fetchLoanBilateralOffsetDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许放弃草稿");
  return cancelLoanBilateralOffset(id, {
    expectedRevision,
    cancelReason: "制单人主动放弃草稿"
  });
}

async function resubmitBilateralOffsetWithCapability(
  id: string,
  payload: ResubmitLoanBilateralOffsetInput
) {
  const capability = await fetchLoanBilateralOffsetDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitLoanBilateralOffset(id, payload);
}

async function onEvidenceFilesChange(files: UploadFile[]) {
  stagedEvidenceFiles.value = files;
  const latest = files[files.length - 1];
  const raw = latest?.raw as (File & { uploadRequestKey?: string }) | undefined;
  if (!(raw instanceof File)) return;
  const requestKey = raw.uploadRequestKey;
  uploading.value = true;
  submitError.value = "";
  try {
    evidenceFile.value = canDirectConfirm.value
      ? await uploadDirectBilateralEvidenceWithCapability(raw, crypto.randomUUID())
      : await uploadReviewBilateralEvidenceWithCapability(raw, crypto.randomUUID());
    toastSuccess(`已上传双方确认单：${evidenceFile.value.originalName}`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "确认单附件上传失败，请重新选择");
  } finally {
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    uploading.value = false;
  }
}

function clearEvidenceFile() {
  evidenceFile.value = null;
}

function validateBilateralFields(): { normalizedAmount: string } | null {
  submitError.value = "";

  if (!form.counterpartyKey.trim() || !selectedCandidate.value) {
    submitError.value = "请选择同时存在对外出借与外部垫资借入可抵扣余额的往来对象";
    return null;
  }
  if (!form.offsetOn.trim()) {
    submitError.value = "请选择互抵日期";
    return null;
  }
  if (isFutureOffsetDate.value) {
    submitError.value = "互抵日期不能晚于今日，请核对真实互抵日期";
    return null;
  }

  const normalizedAmount = normalizedPositiveAmount.value;
  if (!normalizedAmount) {
    submitError.value = "请填写大于 0 的互抵金额（最多保留四位小数）";
    return null;
  }
  if (postOffsetPreview.value?.exceedsMaxOffset) {
    submitError.value = `互抵金额不能超过本次可互抵上限（${formatLoanLedgerYuan(selectedCandidate.value.maxOffsetYuan)}）`;
    return null;
  }

  if (!form.basisText.trim()) {
    submitError.value = "请填写双方往来互抵依据";
    return null;
  }
  return { normalizedAmount };
}

async function saveEntityDraft() {
  if (!isEntityDraft.value || !editId.value) return;
  const validated = validateBilateralFields();
  if (!validated) return;
  savingEntityDraft.value = true;
  try {
    const keepExistingEvidenceFile =
      Boolean(initialEvidenceFileId.value) &&
      evidenceFile.value?.id === initialEvidenceFileId.value;
    const updated = await saveBilateralOffsetDraftWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      counterpartyKey: form.counterpartyKey.trim(),
      amountYuan: validated.normalizedAmount,
      offsetOn: form.offsetOn,
      basisText: form.basisText.trim(),
      note: form.note.trim() || undefined,
      evidenceFileId: keepExistingEvidenceFile ? undefined : (evidenceFile.value?.id ?? undefined),
      keepExistingEvidenceFile
    });
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    initialEvidenceFileId.value = updated.evidenceFile?.id ?? null;
    initialFormState.value = serializeFormState();
    toastSuccess(`双向互抵草稿 ${updated.code} 已保存`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "双向互抵草稿保存失败，请核对后重试");
  } finally {
    savingEntityDraft.value = false;
  }
}

async function abandonEntityDraft() {
  if (!isEntityDraft.value || !editId.value) return;
  submitting.value = true;
  submitError.value = "";
  try {
    const updated = await cancelBilateralOffsetDraftWithCapability(
      editId.value,
      editRevision.value
    );
    unsavedGuard.markSubmitted();
    toastSuccess(`已放弃双向互抵草稿 ${updated.code}`);
    await router.replace(`/借款总台账/双向互抵/${encodeURIComponent(updated.id)}`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "放弃草稿失败，请刷新后重试");
  } finally {
    submitting.value = false;
  }
}

async function submit() {
  const validated = validateBilateralFields();
  if (!validated) return;
  const { normalizedAmount } = validated;

  if (canDirectConfirm.value && !form.confirmationPassword.trim()) {
    submitError.value = "财务主管直接生效双向互抵必须输入本人当前登录密码二次确认";
    return;
  }

  submitting.value = true;
  try {
    if (isResubmit.value && editId.value) {
      const keepExistingEvidenceFile =
        Boolean(initialEvidenceFileId.value) &&
        evidenceFile.value?.id === initialEvidenceFileId.value;
      const updated = await resubmitBilateralOffsetWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        counterpartyKey: form.counterpartyKey.trim(),
        amountYuan: normalizedAmount,
        offsetOn: form.offsetOn,
        basisText: form.basisText.trim(),
        note: form.note.trim() || undefined,
        evidenceFileId: keepExistingEvidenceFile ? undefined : (evidenceFile.value?.id ?? undefined),
        keepExistingEvidenceFile
      });
      unsavedGuard.markSubmitted();
      toastSuccess(`双向互抵单 ${updated.code} 已修改并重新提交财务主管复核`);
      submittedResult.value = {
        code: updated.code,
        statusLabel: "待财务复核",
        statusTone: "primary",
        title: "双方欠款互抵已重新提交复核",
        subtitle: "已提交财务主管复核，审核确认后将按借出先后顺序对抵双边台账（不动资金账户余额）。",
        amountText: formatLoanLedgerYuan(normalizedAmount),
        counterpartyName: selectedCandidate.value?.counterpartyName ?? editCounterpartyName.value,
        approvalRoute: ["修改重提", "财务主管复核确认"],
        smsTimingHint: "本单据已进入待财务主管复核队列，财务主管可在借款总台账办理复核；可点击下方「查看单据详情」查阅。",
        detailPath: `/借款总台账/双向互抵/${encodeURIComponent(updated.id)}`
      };
      return;
    }

    const passwordToSubmit = canDirectConfirm.value ? form.confirmationPassword : undefined;
    form.confirmationPassword = "";

    const createPayload: CreateLoanBilateralOffsetInput = {
      counterpartyKey: form.counterpartyKey.trim(),
      amountYuan: normalizedAmount,
      offsetOn: form.offsetOn,
      basisText: form.basisText.trim(),
      note: form.note.trim() || undefined,
      evidenceFileId: evidenceFile.value?.id ?? undefined,
      idempotencyKey: form.idempotencyKey,
      confirmationPassword: passwordToSubmit
    };
    const created = canDirectConfirm.value
      ? await createDirectBilateralOffsetWithCapability(createPayload)
      : await createReviewBilateralOffsetWithCapability(createPayload);

    await formDraft.consumeDraft();
    unsavedGuard.markSubmitted();
    const confirmed = created.status === "confirmed";
    toastSuccess(
      confirmed
        ? `双向互抵单 ${created.code} 已一步生效，借出与借入双边台账已同步冲抵`
        : `双向互抵单 ${created.code} 已提交财务主管复核`
    );
    submittedResult.value = {
      code: created.code,
      statusLabel: confirmed ? "已生效" : "待财务复核",
      statusTone: confirmed ? "success" : "primary",
      title: confirmed ? "双方欠款互抵已立即生效" : "双方欠款互抵已提交复核",
      subtitle: confirmed
        ? "借出与借入双边台账已同步冲抵，不动任何资金账户余额；如需核对凭证或冲销请前往详情页。"
        : "已提交财务主管复核，复核确认前不会扣减双边待还本金；您可在详情页跟进进度。",
      amountText: formatLoanLedgerYuan(normalizedAmount),
      counterpartyName: selectedCandidate.value?.counterpartyName ?? "",
      approvalRoute: confirmed ? [] : ["制单提交", "财务主管复核确认"],
      smsTimingHint: confirmed
        ? "本单据已直接生效入账，无需等待审批短信通知；可点击下方「查看单据详情」查阅归档确认单。"
        : "本单据已进入待财务主管复核队列，财务主管可在借款总台账办理复核；可点击下方「查看单据详情」跟进进度。",
      detailPath: `/借款总台账/双向互抵/${encodeURIComponent(created.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "双向显式互抵提交失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}

function buildFallbackCandidateFromDetail(
  detail: Awaited<ReturnType<typeof fetchLoanBilateralOffsetDetail>>
): LoanBilateralOffsetCandidate | null {
  const out = detail.outboundRollingSummary;
  const inbound = detail.inboundRollingSummary;
  if (!out || !inbound) return null;
  const outUnits = parseYuanTenThousandths(out.netRemainingPrincipalYuan) ?? 0n;
  const inAvailUnits = parseYuanTenThousandths(inbound.totalAvailableForFormalApplyYuan) ?? 0n;
  const inNetUnits = parseYuanTenThousandths(inbound.netRemainingPrincipalYuan) ?? 0n;
  const maxUnits = outUnits < inAvailUnits ? outUnits : inAvailUnits;
  const diffUnits = outUnits - inNetUnits;
  const formatUnits = (u: bigint) => {
    const neg = u < 0n;
    const abs = neg ? -u : u;
    return `${neg ? "-" : ""}${(abs / 10000n).toString()}.${(abs % 10000n).toString().padStart(4, "0")}`;
  };
  return {
    counterpartyKey: detail.counterpartyKey,
    counterpartyKind: detail.counterpartyKind,
    counterpartyId: detail.counterpartyId,
    counterpartyName: detail.counterpartyName,
    outboundTotalPrincipalYuan: out.totalPrincipalYuan,
    outboundNetRemainingYuan: out.netRemainingPrincipalYuan,
    outboundConfirmedBilateralOffsetYuan: out.totalConfirmedBilateralOffsetYuan,
    inboundTotalPrincipalYuan: inbound.totalPrincipalYuan,
    inboundFormalOccupiedYuan: inbound.totalFormalReservedYuan,
    inboundNetRemainingYuan: inbound.netRemainingPrincipalYuan,
    inboundAvailableForOffsetYuan: inbound.totalAvailableForFormalApplyYuan,
    inboundConfirmedBilateralOffsetYuan:
      detail.inboundBilateralSummary?.totalConfirmedYuan ?? "0.0000",
    maxOffsetYuan: formatUnits(maxUnits),
    referenceNetDiffYuan: formatUnits(diffUnits < 0n ? -diffUnits : diffUnits),
    referenceNetDirection:
      diffUnits > 0n ? "they_owe_us" : diffUnits < 0n ? "we_owe_them" : "balanced"
  };
}

async function initPage() {
  loading.value = true;
  loadError.value = "";
  queryPreselectWarning.value = "";
  try {
    options.value = await fetchLoanBilateralOffsetOptions();
    if (editId.value) {
      const detail = await fetchLoanBilateralOffsetDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      editStatus.value = detail.status;
      returnReasonBanner.value = detail.returnReason ?? "";
      editCounterpartyName.value = detail.counterpartyName;
      editCounterpartyFallbackCandidate.value = buildFallbackCandidateFromDetail(detail);
      form.counterpartyKey = detail.counterpartyKey;
      form.offsetOn = detail.offsetOn;
      form.amountYuan = detail.amountYuan;
      form.basisText = detail.basisText;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
      initialEvidenceFileId.value = detail.evidenceFile?.id ?? null;
    } else {
      form.offsetOn = options.value.defaultOffsetOn || chinaDateOnly();
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        const queryKey = readSingleRouteQuery(route.query, "counterpartyKey");
        if (queryKey) {
          const matched = eligibleCandidates.value.find(
            (item) => item.counterpartyKey === queryKey
          );
          if (matched) {
            form.counterpartyKey = matched.counterpartyKey;
          } else {
            queryPreselectWarning.value =
              "链接指定的往来对象当前不同时满足「对外出借净待还 > 0」且「借入可抵扣余额 > 0」（可能已被在途正式归还申请占用或已结清），请重新选择可互抵对象。";
          }
        } else if (eligibleCandidates.value.length === 1) {
          form.counterpartyKey = eligibleCandidates.value[0]!.counterpartyKey;
        }
        formDraft.markBaseline();
      }
    }
    initialFormState.value = serializeFormState();
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "双向显式互抵选项读取失败，请刷新重试");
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
    :title="isEntityDraft ? '编辑双方欠款互抵草稿' : isResubmit ? '修改并重新提交双方欠款互抵' : '发起双方欠款互抵'"
    subtitle="同一往来对象既有对外出借又有外部垫资借入时默认分开记账；经双方确认后可不动任何资金账户余额，按借出先后顺序自动对抵。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? submittedResult.statusLabel : ''"
    :status-tone="submittedResult ? submittedResult.statusTone : 'default'"
    back-label="返回借款总台账"
    :busy="submitting || savingEntityDraft"
    :sticky-footer="showFooterActionBar"
    @back="handleBack"
  >
    <template
      v-if="isEntityDraft && !submittedResult"
      #header-actions
    >
      <t-popconfirm
        theme="danger"
        content="确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。"
        @confirm="abandonEntityDraft"
      >
        <t-button
          variant="outline"
          theme="danger"
          :disabled="submitting || savingEntityDraft || uploading"
        >
          放弃草稿
        </t-button>
      </t-popconfirm>
    </template>

    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-text="submittedResult.amountText"
      amount-label="本次互抵金额"
      business-type-label="双方欠款互抵"
      payer-label="往来对象"
      :payer-name="submittedResult.counterpartyName"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续发起互抵"
      :show-create-another="!isResubmit"
      secondary-action-label="返回借款总台账"
      secondary-action-to="/借款总台账"
      @create-another="handleCreateAnother"
    />

    <template v-else>
    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    />

    <t-alert
      v-if="queryPreselectWarning"
      theme="warning"
      :message="queryPreselectWarning"
    />

    <t-alert
      v-if="isEntityDraft"
      theme="info"
      title="当前正在编辑已撤回的双方欠款互抵草稿"
      message="您可变更互抵往来对象、金额、日期或依据，点击「保存草稿」暂存或直接重新提交财务主管复核，也可放弃本草稿。"
    />

    <t-alert
      v-if="isResubmit && returnReasonBanner"
      theme="warning"
      :title="`财务主管退回原因：${returnReasonBanner}`"
      message="请核对互抵金额、日期与双方确认依据后重新提交财务主管复核；如不再办理可返回详情页点击「放弃退回单」。"
    />

    <JgResultState
      v-if="!loading && !loadError && !isResubmit && eligibleCandidates.length === 0 && !formDraft.draftId.value && !hasRouteDraftId"
      status="empty"
      title="当前没有可发起双向互抵的往来对象"
      description="需要同一往来对象同时有「未收回的对外出借」和「未结清的可抵扣借入（扣除在途正式归还占额）」两笔余额，才能按借出先后顺序对抵。您可先返回借款总台账登记或核对双方往来。"
    >
      <template #actions>
        <t-button
          theme="primary"
          @click="handleBack"
        >
          返回借款总台账
        </t-button>
      </template>
    </JgResultState>

    <div
      v-else-if="!loading && !loadError"
      class="bilateral-form"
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
        title="草稿恢复后已按最新双边可互抵额度复检，请确认后再提交"
        :message="draftRecheckWarnings.join('；')"
      />
      <t-card
        title="一、选择双边往来对象与实时额度核对"
        :bordered="true"
      >
        <div class="bilateral-form__field">
          <label>可互抵往来对象（必填，支持修改并按最新双边可抵扣余额实时核对）</label>
          <t-select
            v-model="form.counterpartyKey"
            :options="candidateSelectOptions"
            filterable
            placeholder="选择存在双向未清往来的个人或外部单位"
            :disabled="submitting"
          />
          <span
            v-if="isResubmit && editCounterpartyName && selectedCandidate && selectedCandidate.counterpartyName !== editCounterpartyName"
            class="bilateral-form__hint"
          >
            已由原往来对象「{{ editCounterpartyName }}」切换为「{{ selectedCandidate.counterpartyName }}」，系统将按新对象的双边可互抵额度校验。
          </span>
        </div>

        <div
          v-if="selectedCandidate"
          class="bilateral-form__preview"
        >
          <div class="bilateral-form__preview-head">
            <strong>双边可互抵额度实时核对：{{ selectedCandidate.counterpartyName }}</strong>
            <JgStatusTag
              :label="`${bilateralDirectionLabel(selectedCandidate.referenceNetDirection)} · ${formatLoanLedgerYuan(selectedCandidate.referenceNetDiffYuan)}`"
              tone="default"
              :dot="false"
            />
          </div>

          <BusinessStatusSummary
            :items="[
              {
                label: '对方欠我们（借出净待还）',
                value: formatLoanLedgerYuan(selectedCandidate.outboundNetRemainingYuan)
              },
              {
                label: '我们欠对方（可抵扣借入余额）',
                value: formatLoanLedgerYuan(selectedCandidate.inboundAvailableForOffsetYuan)
              },
              {
                label: '本次可互抵上限',
                value: formatLoanLedgerYuan(selectedCandidate.maxOffsetYuan),
                tone: 'primary'
              },
              {
                label: '借入在途正式归还占额',
                value: formatLoanLedgerYuan(selectedCandidate.inboundFormalOccupiedYuan)
              }
            ]"
            appearance="metrics"
          />

          <p class="bilateral-form__hint">
            借入侧净待还总额 {{ formatLoanLedgerYuan(selectedCandidate.inboundNetRemainingYuan) }}，已扣除在途/已批正式归还占额 {{ formatLoanLedgerYuan(selectedCandidate.inboundFormalOccupiedYuan) }}，故当前可互抵借入本金为 {{ formatLoanLedgerYuan(selectedCandidate.inboundAvailableForOffsetYuan) }}（不挤占正式归还申请）。
          </p>
        </div>
      </t-card>

      <t-card
        title="二、填写互抵金额、日期、依据与确认单"
        :bordered="true"
      >
        <div class="bilateral-form__grid">
          <div class="bilateral-form__field">
            <label>互抵日期（必填，不可晚于今日）</label>
            <t-date-picker
              v-model="form.offsetOn"
              value-type="YYYY-MM-DD"
              :disabled="submitting"
            />
            <span
              v-if="isFutureOffsetDate"
              class="bilateral-form__error-text"
            >互抵日期不能晚于今日</span>
          </div>

          <div class="bilateral-form__field">
            <div class="bilateral-form__label-row">
              <label>本次互抵金额（元，必填，须 &le; 可互抵上限）</label>
              <t-button
                v-if="selectedCandidate"
                variant="text"
                theme="primary"
                size="small"
                :disabled="submitting"
                @click="fillMaxOffsetAmount"
              >
                按上限全额互抵
              </t-button>
            </div>
            <JgMoneyInput
              v-model="form.amountYuan"
              unit="yuan"
              :max-decimals="4"
              required
              placeholder="例如 20000.00"
              :disabled="submitting"
              aria-label="本次互抵金额（元）"
            />
          </div>
        </div>

        <t-alert
          v-if="postOffsetPreview && postOffsetPreview.exceedsMaxOffset"
          theme="error"
          :message="`本次填写互抵金额超过可互抵上限 ${formatLoanLedgerYuan(postOffsetPreview.exceedByYuan)}（上限 ${formatLoanLedgerYuan(selectedCandidate?.maxOffsetYuan)}），请调低金额后再提交。`"
        />

        <div
          v-if="postOffsetPreview && !postOffsetPreview.exceedsMaxOffset"
          class="bilateral-form__post-preview"
        >
          <div class="bilateral-form__preview-head">
            <strong>互抵生效后双边剩余预览（不动任何资金账户余额）</strong>
            <span class="bilateral-form__hint">
              互抵后：{{ bilateralDirectionLabel(postOffsetPreview.afterReferenceNetDirection) }} {{ formatLoanLedgerYuan(postOffsetPreview.afterReferenceNetDiffYuan) }}
            </span>
          </div>
          <BusinessStatusSummary
            :items="[
              {
                label: '互抵后对方欠我们',
                value: formatLoanLedgerYuan(postOffsetPreview.afterOutboundNetRemainingYuan)
              },
              {
                label: '互抵后可抵扣借入剩余',
                value: formatLoanLedgerYuan(postOffsetPreview.afterInboundAvailableForOffsetYuan)
              },
              {
                label: '互抵后借入净待还',
                value: formatLoanLedgerYuan(postOffsetPreview.afterInboundNetRemainingYuan)
              },
              {
                label: '资金账户余额变动',
                value: '¥0.00（不动余额）',
                tone: 'success'
              }
            ]"
            appearance="metrics"
          />
        </div>

        <div class="bilateral-form__field">
          <label>双方互抵依据（必填）</label>
          <t-textarea
            v-model="form.basisText"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="请写明双方书面互抵协议编号、微信/会议对账确认结论及抵扣范围"
            :disabled="submitting"
          />
        </div>

        <div class="bilateral-form__field">
          <label>双方确认单附件（选填，支持图片或 PDF，私有加密存储）</label>
          <DurableFilePicker
            ref="evidencePickerRef"
            :model-value="stagedEvidenceFiles"
            :owner="auth.user?.id || 'loan-bilateral-offset'"
            :scope="evidencePickerScope"
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            :limit-bytes="20 * 1024 * 1024"
            :disabled="uploading || submitting"
            :run-mutation="runAttachmentMutation"
            @update:model-value="onEvidenceFilesChange"
          />
          <div
            v-if="evidenceFile"
            class="bilateral-form__upload-row"
          >
            <span class="bilateral-form__file-name">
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

        <div class="bilateral-form__field">
          <label>备注说明（选填）</label>
          <t-textarea
            v-model="form.note"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可补充对账明细或项目往来说明"
            :disabled="submitting"
          />
        </div>

        <t-alert
          v-if="!canDirectConfirm"
          theme="info"
          message="当前为出纳提单 / 退回重提轨道：提交后进入「待财务主管复核」状态，复核生效前不会扣减双边待还本金。"
        />

        <div
          v-if="canDirectConfirm"
          class="bilateral-form__field"
        >
          <label>本人登录密码二次确认（财务主管一步生效必填，绝不保存本地）</label>
          <t-input
            v-model="form.confirmationPassword"
            type="password"
            autocomplete="off"
            placeholder="请输入本人当前登录密码以一步生效双向互抵"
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
      v-if="showFooterActionBar"
      #footer
    >
      <JgFormActionBar
        :missing-count="missingRequiredItems.length"
        :missing-items="missingRequiredItems"
        :amount-text="actionBarAmountText"
        amount-label="本次互抵金额"
        cancel-label="取消返回"
        draft-label="保存草稿"
        :show-draft="!isResubmit || isEntityDraft"
        :primary-label="primaryActionLabel"
        :busy="submitting || savingEntityDraft"
        :draft-loading="isEntityDraft ? savingEntityDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="uploading || savingEntityDraft || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="!canSubmitForm"
        @cancel="handleBack"
        @save-draft="handleActionBarSaveDraft"
        @submit="submit"
      />
    </template>
  </JgActionPageShell>
</template>

<style scoped>
.bilateral-form {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.bilateral-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}

.bilateral-form__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-sm);
}

.bilateral-form__field label {
  font-size: var(--jg-font-size-body);
  font-weight: 500;
  color: var(--jg-color-text-secondary);
}

.bilateral-form__label-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.bilateral-form__locked-party {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.bilateral-form__preview,
.bilateral-form__post-preview {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}

.bilateral-form__preview-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.bilateral-form__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.bilateral-form__error-text {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-danger);
}

.bilateral-form__upload-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
}

.bilateral-form__file-name {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}
</style>
