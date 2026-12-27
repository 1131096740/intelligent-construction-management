<script setup lang="ts">
import { normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { formatUnknownApiError } from "../../api/error-message";
import {
  abandonOutboundLoanDraft,
  createOutboundLoan,
  fetchOutboundLoanDetail,
  fetchOutboundLoanOptions,
  resubmitOutboundLoan,
  saveOutboundLoanDraft,
  uploadOutboundLoanEvidenceFile,
  type OutboundLoanBorrowerKind,
  type OutboundLoanOptionsResponse,
  type OutboundLoanPreferredChannel,
  type OutboundLoanPrivateFile
} from "../../api/outbound-loan.api";
import { useAuthStore } from "../../auth/auth.store";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgSubmitResult, { resolveApprovalSmsTimingHint } from "../../components/JgSubmitResult.vue";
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
import OutboundLoanBorrowerSelector from "./components/OutboundLoanBorrowerSelector.vue";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const evidencePickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const stagedEvidenceFiles = ref<UploadFile[]>([]);
const evidencePickerScope = `outbound-loan-form:${crypto.randomUUID()}`;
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
const editStatus = ref("");
const editStatusLabel = ref("");
const canResubmitApproval = ref(false);
const canEditDraft = ref(false);
const canAbandonDraft = ref(false);
const savingDraft = ref(false);
const abandonDialogVisible = ref(false);
const abandonReason = ref("");
const abandonError = ref("");
const abandoning = ref(false);
const options = ref<OutboundLoanOptionsResponse | null>(null);
const evidenceFile = ref<OutboundLoanPrivateFile | null>(null);
const draftRecheckWarnings = ref<string[]>([]);
const submittedResult = ref<{
  code: string;
  title: string;
  subtitle: string;
  amountText: string;
  scopeLabel: string;
  borrowerName: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);

const form = reactive({
  borrowerKind: "" as OutboundLoanBorrowerKind | "",
  borrowerBusinessPartyId: "",
  borrowerUserId: "",
  borrowerName: "",
  projectId: "",
  amountYuan: "",
  expectedRepayOn: "",
  preferredFundingChannel: "company" as OutboundLoanPreferredChannel,
  reason: "",
  interestNote: "",
  note: "",
  idempotencyKey: crypto.randomUUID()
});

const initialFormState = ref("");
function serializeFormState(): string {
  return JSON.stringify({
    borrowerKind: form.borrowerKind,
    borrowerBusinessPartyId: form.borrowerBusinessPartyId,
    borrowerUserId: form.borrowerUserId,
    borrowerName: form.borrowerName,
    projectId: form.projectId,
    amountYuan: form.amountYuan,
    expectedRepayOn: form.expectedRepayOn,
    preferredFundingChannel: form.preferredFundingChannel,
    reason: form.reason,
    interestNote: form.interestNote,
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

const projectOptions = computed(() =>
  (options.value?.projects ?? []).map((item) => ({
    label: item.code ? `${item.name}（${item.code}）` : item.name,
    value: item.id
  }))
);

const canApplyCompanyLevel = computed(() => Boolean(options.value?.canApplyCompanyLevel));
const canSubmitForm = computed(() =>
  isResubmit.value
    ? (canResubmitApproval.value || canEditDraft.value)
    : Boolean(options.value?.canApplyApproval)
);
const isReadonlyResubmitBlocked = computed(
  () =>
    isResubmit.value &&
    !loading.value &&
    !loadError.value &&
    !canResubmitApproval.value &&
    !canEditDraft.value
);
const showFooterActionBar = computed(
  () =>
    !submittedResult.value &&
    !loading.value &&
    !loadError.value &&
    !isReadonlyResubmitBlocked.value
);

const draftEnabled = computed(() => !isResubmit.value);
const formDraft = useServerFormDraft({
  formKey: "outbound_loan",
  schemaVersion: 1,
  enabled: draftEnabled,
  autoRestoreFromRoute: false,
  isSubmitting: submitting,
  getSnapshot: () => {
    const borrowerLabel =
      form.borrowerKind === "construction_enterprise"
        ? (options.value?.constructionEnterprises.find(
            (item) => item.id === form.borrowerBusinessPartyId
          )?.name ?? form.borrowerName.trim())
        : form.borrowerName.trim() ||
          (options.value?.employees.find((item) => item.id === form.borrowerUserId)?.name ?? "");
    const projectName =
      options.value?.projects.find((item) => item.id === form.projectId)?.name ?? "";
    const titleBase = projectName ? `${projectName} · 对外出借` : "对外出借";
    return {
      title: borrowerLabel ? `${titleBase}（${borrowerLabel}）` : titleBase,
      amountText: formatDraftAmountText(form.amountYuan),
      projectId: form.projectId || null,
      payload: {
        borrowerKind: form.borrowerKind,
        borrowerBusinessPartyId: form.borrowerBusinessPartyId,
        borrowerUserId: form.borrowerUserId,
        borrowerName: form.borrowerName,
        projectId: form.projectId,
        amountYuan: form.amountYuan,
        expectedRepayOn: form.expectedRepayOn,
        preferredFundingChannel: form.preferredFundingChannel,
        reason: form.reason,
        interestNote: form.interestNote,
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

    const rawKind = readDraftString(data, "borrowerKind");
    const validKinds: OutboundLoanBorrowerKind[] = [
      "construction_enterprise",
      "person",
      "other"
    ];
    form.borrowerKind = validKinds.includes(rawKind as OutboundLoanBorrowerKind)
      ? (rawKind as OutboundLoanBorrowerKind)
      : "";

    const savedPartyId = readDraftString(data, "borrowerBusinessPartyId");
    const savedUserId = readDraftString(data, "borrowerUserId");
    const savedBorrowerName = readDraftString(data, "borrowerName");
    form.borrowerBusinessPartyId = "";
    form.borrowerUserId = "";
    form.borrowerName = savedBorrowerName;

    if (form.borrowerKind === "construction_enterprise") {
      if (savedPartyId) {
        if (
          (options.value?.constructionEnterprises ?? []).some((item) => item.id === savedPartyId)
        ) {
          form.borrowerBusinessPartyId = savedPartyId;
        } else {
          warnings.push("原草稿所选施工企业已不在当前资料库列表，请重新选择");
        }
      }
    } else if (form.borrowerKind === "person") {
      if (savedUserId) {
        if ((options.value?.employees ?? []).some((item) => item.id === savedUserId)) {
          form.borrowerUserId = savedUserId;
        } else {
          warnings.push("原草稿所选在职员工已不在当前在职列表，请核对借款人身份");
        }
      }
    } else if (form.borrowerKind === "other") {
      form.borrowerBusinessPartyId = savedPartyId;
    }

    const savedProjectId = readDraftString(data, "projectId");
    if (savedProjectId) {
      if ((options.value?.projects ?? []).some((item) => item.id === savedProjectId)) {
        form.projectId = savedProjectId;
      } else {
        form.projectId = "";
        warnings.push("原草稿所选关联项目已不在当前可选列表，请重新确认项目归属");
      }
    } else {
      form.projectId = "";
    }

    form.amountYuan = readDraftString(data, "amountYuan");
    form.expectedRepayOn = readDraftString(data, "expectedRepayOn");
    const rawChannel = readDraftString(data, "preferredFundingChannel", "company");
    form.preferredFundingChannel = rawChannel === "public_cash" ? "public_cash" : "company";
    form.reason = readDraftString(data, "reason");
    form.interestNote = readDraftString(data, "interestNote");
    form.note = readDraftString(data, "note");
    evidenceFile.value = extractDraftAttachmentMeta(draft.attachments, "evidence");

    await nextTick();
    draftRecheckWarnings.value = warnings;
  }
});

async function handleManualSaveServerDraft() {
  const saved = await formDraft.saveDraft();
  if (saved) {
    toastSuccess("草稿已保存");
  }
}

async function resetFormForNextEntry() {
  form.borrowerKind = "";
  form.borrowerBusinessPartyId = "";
  form.borrowerUserId = "";
  form.borrowerName = "";
  form.projectId =
    !options.value?.canApplyCompanyLevel && options.value?.projects.length === 1
      ? options.value.projects[0]!.id
      : "";
  form.amountYuan = "";
  form.expectedRepayOn = "";
  form.preferredFundingChannel = "company";
  form.reason = "";
  form.interestNote = "";
  form.note = "";
  form.idempotencyKey = crypto.randomUUID();
  evidenceFile.value = null;
  stagedEvidenceFiles.value = [];
  draftRecheckWarnings.value = [];
  submitError.value = "";
  await nextTick();
}

async function handleSaveServerDraftAndStartNext() {
  if (submitting.value || uploading.value || formDraft.status.value === "conflict") return;
  const result = await formDraft.saveDraftAndStartNext(resetFormForNextEntry);
  notifySaveDraftAndStartNextResult(result, {
    errorMessage: formDraft.errorMessage.value
  });
}

const approvalFlowSummary = computed(() =>
  form.projectId
    ? "关联项目出借走 4 岗多人审批：综合部主管 + 项目经理 + 财务主管 + 总经理/董事长（二选一）。审批通过后进入已批待放款。"
    : "公司层面出借（未挂项目）走 3 岗多人审批：综合部主管 + 财务主管 + 总经理/董事长（二选一）。审批通过后进入已批待放款。"
);

const currentBorrowerLabel = computed(() => {
  if (form.borrowerKind === "construction_enterprise") {
    return (
      options.value?.constructionEnterprises.find(
        (item) => item.id === form.borrowerBusinessPartyId
      )?.name ?? form.borrowerName.trim()
    );
  }
  return (
    form.borrowerName.trim() ||
    (options.value?.employees.find((item) => item.id === form.borrowerUserId)?.name ?? "")
  );
});

const approvalRouteSteps = computed(() =>
  form.projectId
    ? ["项目经理", "综合部主管", "财务主管", "董事长/总经理（二选一）"]
    : ["综合部主管", "财务主管", "董事长/总经理（二选一）"]
);

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!form.borrowerKind) items.push("借款人类型");
  if (form.borrowerKind === "construction_enterprise" && !form.borrowerBusinessPartyId) {
    items.push("借款施工企业");
  }
  if (form.borrowerKind === "person" && !form.borrowerUserId && !form.borrowerName.trim()) {
    items.push("借款人姓名");
  }
  if (form.borrowerKind === "other" && !form.borrowerName.trim()) {
    items.push("外部单位名称");
  }
  if (!canApplyCompanyLevel.value && !form.projectId) items.push("关联项目");
  if (!form.amountYuan.trim()) items.push("出借金额");
  if (!form.reason.trim()) items.push("借款事由");
  return items;
});

function handleActionBarSaveDraft() {
  if (canEditDraft.value) {
    void saveDraft();
    return;
  }
  void handleManualSaveServerDraft();
}

async function handleCreateAnother() {
  submittedResult.value = null;
  unsavedGuard.resetSubmitted();
  await resetFormForNextEntry();
  formDraft.resetDraftState?.();
}

async function uploadCreateOutboundLoanEvidenceWithCapability(
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canApplyApproval;
  if (!operationAllowed) throw new Error("当前岗位无权上传对外出借附件");
  return uploadOutboundLoanEvidenceFile(file, idempotencyKey);
}

async function uploadResubmitOutboundLoanEvidenceWithCapability(
  id: string,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canResubmitApproval;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权上传对外出借附件");
  return uploadOutboundLoanEvidenceFile(file, idempotencyKey);
}

async function saveDraftOutboundLoanWithCapability(
  id: string,
  payload: Parameters<typeof saveOutboundLoanDraft>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许保存草稿");
  return saveOutboundLoanDraft(id, payload);
}

async function abandonDraftOutboundLoanWithCapability(
  id: string,
  payload: Parameters<typeof abandonOutboundLoanDraft>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canAbandonDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许放弃该草稿");
  return abandonOutboundLoanDraft(id, payload);
}

async function createOutboundLoanWithCapability(
  payload: Parameters<typeof createOutboundLoan>[0]
) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canApplyApproval;
  if (!operationAllowed) throw new Error("当前岗位无权发起新的对外出借申请");
  return createOutboundLoan(payload);
}

async function resubmitOutboundLoanWithCapability(
  id: string,
  payload: Parameters<typeof resubmitOutboundLoan>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canResubmitApproval;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitOutboundLoan(id, payload);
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
    evidenceFile.value = editId.value
      ? await uploadResubmitOutboundLoanEvidenceWithCapability(
          editId.value,
          raw,
          crypto.randomUUID()
        )
      : await uploadCreateOutboundLoanEvidenceWithCapability(raw, crypto.randomUUID());
    toastSuccess(`已上传附件：${evidenceFile.value.originalName}`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "借款协议/借条附件上传失败，请重新选择");
  } finally {
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    uploading.value = false;
  }
}

function buildValidatedBasePayload() {
  if (!canSubmitForm.value) {
    submitError.value = "当前岗位无权发起新的对外出借申请";
    return null;
  }
  if (!form.borrowerKind) {
    submitError.value = "请选择借款人类型";
    return null;
  }
  if (form.borrowerKind === "construction_enterprise" && !form.borrowerBusinessPartyId) {
    submitError.value = "请从施工企业资料库中选择借款施工企业";
    return null;
  }
  if (form.borrowerKind === "person" && !form.borrowerUserId && !form.borrowerName.trim()) {
    submitError.value = "请填写借款人姓名或选择系统内在职员工";
    return null;
  }
  if (form.borrowerKind === "other" && !form.borrowerName.trim()) {
    submitError.value = "请填写外部单位名称";
    return null;
  }
  if (!canApplyCompanyLevel.value && !form.projectId) {
    submitError.value = "当前岗位仅限发起关联自己负责项目的对外出借，请选择关联项目";
    return null;
  }

  let normalizedAmount = "";
  try {
    normalizedAmount = normalizeBusinessAmount(form.amountYuan.trim()) ?? "";
  } catch {
    normalizedAmount = "";
  }
  if (!normalizedAmount || normalizedAmount === "0.0000") {
    submitError.value = "请填写大于 0 的出借金额（最多保留四位小数）";
    return null;
  }
  if (!form.reason.trim()) {
    submitError.value = "请填写借款事由（必填）";
    return null;
  }

  return {
    borrowerKind: form.borrowerKind,
    ...(form.borrowerBusinessPartyId
      ? { borrowerBusinessPartyId: form.borrowerBusinessPartyId }
      : {}),
    ...(form.borrowerUserId ? { borrowerUserId: form.borrowerUserId } : {}),
    ...(form.borrowerName.trim() ? { borrowerName: form.borrowerName.trim() } : {}),
    ...(form.projectId ? { projectId: form.projectId } : {}),
    amountYuan: normalizedAmount,
    ...(form.expectedRepayOn ? { expectedRepayOn: form.expectedRepayOn } : {}),
    preferredFundingChannel: form.preferredFundingChannel,
    reason: form.reason.trim(),
    ...(form.interestNote.trim() ? { interestNote: form.interestNote.trim() } : {}),
    ...(form.note.trim() ? { note: form.note.trim() } : {}),
    ...(evidenceFile.value ? { evidenceFileId: evidenceFile.value.id } : {})
  };
}

async function saveDraft() {
  submitError.value = "";
  if (!editId.value || !canEditDraft.value) return;
  const basePayload = buildValidatedBasePayload();
  if (!basePayload) return;

  savingDraft.value = true;
  try {
    const updated = await saveDraftOutboundLoanWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      ...basePayload
    });
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    editStatusLabel.value = updated.statusLabel;
    initialFormState.value = serializeFormState();
    toastSuccess(`对外出借草稿 ${updated.code} 已保存`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "保存对外出借草稿失败，请核对后重试");
  } finally {
    savingDraft.value = false;
  }
}

async function confirmAbandonDraft() {
  if (!editId.value || !canAbandonDraft.value) return;
  abandoning.value = true;
  abandonError.value = "";
  try {
    const updated = await abandonDraftOutboundLoanWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      ...(abandonReason.value.trim() ? { reason: abandonReason.value.trim() } : {})
    });
    abandonDialogVisible.value = false;
    unsavedGuard.markSubmitted();
    toastSuccess(`已放弃对外出借草稿 ${updated.code}`);
    await router.replace(`/借款总台账/对外出借/${encodeURIComponent(updated.id)}`);
  } catch (failure) {
    abandonError.value = formatUnknownApiError(failure, "放弃对外出借草稿失败，请刷新重试");
  } finally {
    abandoning.value = false;
  }
}

async function submit() {
  submitError.value = "";
  const basePayload = buildValidatedBasePayload();
  if (!basePayload) return;

  submitting.value = true;
  try {
    const projectName =
      options.value?.projects.find((item) => item.id === form.projectId)?.name ?? "公司层面出借";
    if (isResubmit.value && editId.value) {
      const updated = await resubmitOutboundLoanWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        ...basePayload
      });
      unsavedGuard.markSubmitted();
      toastSuccess(`对外出借申请 ${updated.code} 已修改并重新提交审批`);
      submittedResult.value = {
        code: updated.code,
        title: "对外出借申请已重新提交审批",
        subtitle: "已重新发起多人审批流程，审批通过后将进入已批待放款队列。",
        amountText: basePayload.amountYuan,
        scopeLabel: projectName,
        borrowerName: currentBorrowerLabel.value,
        approvalRoute: approvalRouteSteps.value,
        smsTimingHint: resolveApprovalSmsTimingHint(),
        detailPath: `/借款总台账/对外出借/${encodeURIComponent(updated.id)}`
      };
      return;
    }

    const created = await createOutboundLoanWithCapability({
      ...basePayload,
      idempotencyKey: form.idempotencyKey
    });
    await formDraft.consumeDraft();
    unsavedGuard.markSubmitted();
    toastSuccess(`对外出借申请 ${created.code} 已提交多人审批`);
    submittedResult.value = {
      code: created.code,
      title: "对外出借申请已提交审批",
      subtitle: "已进入多人审批流程，审批通过后将推送至对应放款岗位办理放款。",
      amountText: basePayload.amountYuan,
      scopeLabel: projectName,
      borrowerName: currentBorrowerLabel.value,
      approvalRoute: approvalRouteSteps.value,
      smsTimingHint: resolveApprovalSmsTimingHint(),
      detailPath: `/借款总台账/对外出借/${encodeURIComponent(created.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "对外出借申请提交失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}

async function initPage() {
  loading.value = true;
  loadError.value = "";
  try {
    options.value = await fetchOutboundLoanOptions();
    if (editId.value) {
      const detail = await fetchOutboundLoanDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      editStatus.value = detail.status;
      editStatusLabel.value = detail.statusLabel;
      canResubmitApproval.value = Boolean(detail.canResubmitApproval);
      canEditDraft.value = Boolean(detail.canEditDraft);
      canAbandonDraft.value = Boolean(detail.canAbandonDraft);
      form.borrowerKind = detail.borrowerKind;
      form.borrowerBusinessPartyId = detail.borrowerBusinessPartyId ?? "";
      form.borrowerUserId = detail.borrowerUserId ?? "";
      form.borrowerName = detail.borrowerNameSnapshot;
      form.projectId = detail.projectId ?? "";
      form.amountYuan = detail.amountYuan;
      form.expectedRepayOn = detail.expectedRepayOn ?? "";
      form.preferredFundingChannel = detail.preferredFundingChannel ?? "company";
      form.reason = detail.reason;
      form.interestNote = detail.interestNote ?? "";
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
    } else {
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        if (!options.value.canApplyCompanyLevel && options.value.projects.length === 1) {
          form.projectId = options.value.projects[0]!.id;
        }
        formDraft.markBaseline();
      }
    }
    initialFormState.value = serializeFormState();
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "对外出借表单选项读取失败，请刷新重试");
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
    :title="isResubmit ? '修改并重新提交对外出借申请' : '发起对外出借申请'"
    subtitle="对外出借为纯资金往来（绝不直接计入项目成本或合同已付），经多人审批通过后由实付权限岗位办理放款。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? '审批中' : ''"
    :status-tone="submittedResult ? 'primary' : 'default'"
    :back-to="isResubmit && editId ? `/借款总台账/对外出借/${encodeURIComponent(editId)}` : '/借款总台账'"
    :back-label="isResubmit ? '返回出借详情' : '返回借款总台账'"
    :busy="submitting || savingDraft || abandoning"
    :sticky-footer="showFooterActionBar"
  >
    <template
      v-if="canAbandonDraft && !submittedResult && !isReadonlyResubmitBlocked"
      #header-actions
    >
      <t-button
        theme="danger"
        variant="outline"
        :disabled="submitting || savingDraft || abandoning"
        @click="abandonReason = ''; abandonError = ''; abandonDialogVisible = true"
      >
        放弃申请
      </t-button>
    </template>

    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-text="submittedResult.amountText"
      amount-label="出借本金金额"
      business-type-label="对外出借申请"
      :scope-label="submittedResult.scopeLabel"
      payee-label="借款人"
      :payee-name="submittedResult.borrowerName"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续新建"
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
      v-else-if="!loading && !canSubmitForm"
      theme="warning"
      message="当前岗位无权发起新的对外出借申请（仅限综合部主管/职员、财务主管/出纳，以及关联本人负责项目的项目经理发起）。"
    />

    <t-alert
      v-if="isReadonlyResubmitBlocked"
      theme="warning"
      title="当前单据不可修改或重新提交"
      :message="
        editStatusLabel
          ? `当前对外出借单状态为「${editStatusLabel}」，或当前岗位无编辑/重提权限，已自动切换为只读提示。`
          : '当前对外出借单状态或岗位不允许修改或重新提交，请前往详情页查看最新进度。'
      "
    >
      <template #operation>
        <t-button
          v-if="editId"
          size="small"
          variant="outline"
          @click="router.push(`/借款总台账/对外出借/${encodeURIComponent(editId)}`)"
        >
          前往查看详情
        </t-button>
      </template>
    </t-alert>

    <t-alert
      v-else-if="isResubmit && editStatusLabel"
      :theme="editStatus === 'draft' ? 'info' : 'warning'"
      :message="
        editStatus === 'draft'
          ? '当前单据处于「草稿」状态，可修改全部字段后保存草稿、重新提交新一轮审批，或放弃本申请。'
          : `当前单据状态为「${editStatusLabel}」，修改保存后将重新发起新一轮多人审批。`
      "
    />

    <div
      v-if="!loading && !loadError && !isReadonlyResubmitBlocked"
      class="outbound-loan-form"
    >
      <JgFormDraftBar
        v-if="!isResubmit && canSubmitForm"
        :draft="formDraft"
        :disabled="submitting || uploading"
      >
        <template #actions>
          <t-button
            size="small"
            variant="outline"
            :loading="formDraft.status.value === 'saving'"
            :disabled="submitting || uploading || formDraft.status.value === 'conflict'"
            @click="handleSaveServerDraftAndStartNext"
          >
            存稿并录下一笔
          </t-button>
        </template>
      </JgFormDraftBar>
      <t-alert
        v-if="draftRecheckWarnings.length"
        theme="warning"
        title="草稿恢复后已按最新资料库与项目列表复检，请确认后再提交"
        :message="draftRecheckWarnings.join('；')"
      />
      <t-card
        title="一、借款人信息"
        :bordered="true"
      >
        <OutboundLoanBorrowerSelector
          v-model:borrower-kind="form.borrowerKind"
          v-model:borrower-business-party-id="form.borrowerBusinessPartyId"
          v-model:borrower-user-id="form.borrowerUserId"
          v-model:borrower-name="form.borrowerName"
          :options="options"
          :disabled="submitting || !canSubmitForm"
        />
      </t-card>

      <t-card
        title="二、出借金额、项目归属与放款渠道偏好"
        :bordered="true"
      >
        <div class="outbound-loan-form__grid">
          <div class="outbound-loan-form__field">
            <label class="outbound-loan-form__label">出借金额（必填，仅核算本金）</label>
            <JgMoneyInput
              v-model="form.amountYuan"
              unit="yuan"
              :max-decimals="4"
              required
              placeholder="例如 100000.00"
              :disabled="submitting || !canSubmitForm"
            />
          </div>

          <div class="outbound-loan-form__field">
            <label class="outbound-loan-form__label">
              关联项目（{{ canApplyCompanyLevel ? "选填，留空表示公司层面出借" : "必填，仅限本人负责项目" }}）
            </label>
            <t-select
              v-model="form.projectId"
              :options="projectOptions"
              filterable
              :clearable="canApplyCompanyLevel"
              :placeholder="canApplyCompanyLevel ? '选填：留空则按公司层面出借办理' : '请选择您负责的项目'"
              :disabled="submitting || !canSubmitForm"
            />
          </div>

          <div class="outbound-loan-form__field">
            <label class="outbound-loan-form__label">约定归还日期（选填，逾期将在总台账标红提醒）</label>
            <t-date-picker
              v-model="form.expectedRepayOn"
              value-type="YYYY-MM-DD"
              clearable
              placeholder="选填：YYYY-MM-DD"
              :disabled="submitting || !canSubmitForm"
            />
          </div>
        </div>

        <div class="outbound-loan-form__field">
          <label class="outbound-loan-form__label">预计放款渠道偏好（必填，用于审批通过后流转路径，实付时支持跨账户放款）</label>
          <t-radio-group
            v-model="form.preferredFundingChannel"
            :disabled="submitting || !canSubmitForm"
          >
            <t-radio value="company">
              公司对公户（审批通过后推送出纳办理，财务主管可待补充处理）
            </t-radio>
            <t-radio value="public_cash">
              公共现金（审批通过后推送在任公共现金保管人办理）
            </t-radio>
          </t-radio-group>
        </div>

        <t-alert
          theme="info"
          :message="approvalFlowSummary"
        />
      </t-card>

      <t-card
        title="三、借款事由与协议/借条附件"
        :bordered="true"
      >
        <div class="outbound-loan-form__field">
          <label class="outbound-loan-form__label">借款事由（必填）</label>
          <t-textarea
            v-model="form.reason"
            :autosize="{ minRows: 3, maxRows: 5 }"
            placeholder="请写明出借原因、资金用途及还款来源安排"
            :disabled="submitting || !canSubmitForm"
          />
        </div>

        <div class="outbound-loan-form__field">
          <label class="outbound-loan-form__label">利息约定说明（选填，系统只核算本金、不做自动计息）</label>
          <t-input
            v-model="form.interestNote"
            placeholder="如约定利息请写明利率与结算方式，日后实收利息单独记营业外收入"
            :disabled="submitting || !canSubmitForm"
          />
        </div>

        <div class="outbound-loan-form__field">
          <label class="outbound-loan-form__label">补充备注（选填）</label>
          <t-textarea
            v-model="form.note"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可补充担保人、对接联系方式等备注信息"
            :disabled="submitting || !canSubmitForm"
          />
        </div>

        <div class="outbound-loan-form__field">
          <label class="outbound-loan-form__label">借款协议 / 借条附件（选填，支持放款后补传）</label>
          <DurableFilePicker
            ref="evidencePickerRef"
            :model-value="stagedEvidenceFiles"
            :owner="auth.user?.id || 'outbound-loan-form'"
            :scope="evidencePickerScope"
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            :limit-bytes="20 * 1024 * 1024"
            :disabled="uploading || submitting || !canSubmitForm"
            :run-mutation="runAttachmentMutation"
            @update:model-value="onEvidenceFilesChange"
          />
          <div
            v-if="evidenceFile"
            class="outbound-loan-form__file-row"
          >
            <span>已上传：{{ evidenceFile.originalName }}</span>
            <t-popconfirm
              theme="danger"
              content="确认移除该附件？"
              @confirm="evidenceFile = null"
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
        :amount-text="form.amountYuan.trim() || undefined"
        amount-label="出借本金"
        cancel-label="取消返回"
        draft-label="保存草稿"
        :show-draft="(!isResubmit && canSubmitForm) || canEditDraft"
        :primary-label="isResubmit ? '保存并重新提交多人审批' : '提交对外出借多人审批'"
        :busy="submitting || savingDraft || abandoning"
        :draft-loading="canEditDraft ? savingDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="uploading || savingDraft || abandoning || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="uploading || savingDraft || abandoning || !canSubmitForm"
        @cancel="router.push(isResubmit && editId ? `/借款总台账/对外出借/${encodeURIComponent(editId)}` : '/借款总台账')"
        @save-draft="handleActionBarSaveDraft"
        @submit="submit"
      />
    </template>

    <t-dialog
      attach="body"
      v-model:visible="abandonDialogVisible"
      header="确认放弃对外出借草稿"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: abandoning }"
      :close-on-esc-keydown="!abandoning"
      :close-on-overlay-click="false"
      destroy-on-close
      @confirm="confirmAbandonDraft"
    >
      <div class="outbound-loan-form__field">
        <p>确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。</p>
        <t-alert
          v-if="abandonError"
          theme="error"
          :message="abandonError"
        />
        <t-textarea
          v-model="abandonReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="放弃原因（选填）"
        />
      </div>
    </t-dialog>
  </JgActionPageShell>
</template>

<style scoped>
.outbound-loan-form {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.outbound-loan-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}

.outbound-loan-form__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-sm);
  min-width: 0;
}

.outbound-loan-form__label {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.outbound-loan-form__hint {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.outbound-loan-form__file-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}
</style>
