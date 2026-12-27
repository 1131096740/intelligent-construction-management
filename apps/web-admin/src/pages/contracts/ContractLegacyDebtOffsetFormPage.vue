<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import {
  createContractLegacyDebtOffset,
  fetchContractLegacyDebtOffsetDetail,
  fetchContractLegacyDebtOffsetOptions,
  resubmitContractLegacyDebtOffset,
  updateContractLegacyDebtOffsetDraft,
  uploadContractLegacyDebtOffsetEvidence,
  type ContractLegacyDebtOffsetOptions,
  type ContractLegacyDebtOffsetSourceKind,
  type ContractLegacyDebtOffsetStatus
} from "../../api/contract-legacy-debt-offset.api";
import { formatUnknownApiError } from "../../api/error-message";
import type { FundReceiptEvidenceFile } from "../../api/fund-account-advance.api";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import { useAuthStore } from "../../auth/auth.store";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgSubmitResult from "../../components/JgSubmitResult.vue";
import { useServerFormDraft } from "../../composables/useServerFormDraft";
import { toastSuccess } from "../../lib/feedback-toast";
import { notifySaveDraftAndStartNextResult } from "../../lib/form-draft-next";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import { formatYuanDisplay } from "../../lib/money";
import {
  extractDraftAttachmentMeta,
  formatDraftAmountText,
  readDraftString
} from "../../lib/form-draft-helpers";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const evidencePickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const stagedEvidenceFiles = ref<UploadFile[]>([]);
const evidencePickerScope = `legacy-debt-offset:${crypto.randomUUID()}`;
const runAttachmentMutation = async (task: () => Promise<void>) => {
  await task();
};

const editId = computed(() =>
  typeof route.params.id === "string" ? route.params.id : null
);
const isResubmit = computed(() => Boolean(editId.value));
const editStatus = ref<ContractLegacyDebtOffsetStatus | null>(null);
const isDraftEdit = computed(() => Boolean(editId.value) && editStatus.value === "draft");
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
const options = ref<ContractLegacyDebtOffsetOptions | null>(null);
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
  payerName: string;
  payeeName: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);

const form = reactive({
  projectId: "",
  sourceKind: "inside_contract" as ContractLegacyDebtOffsetSourceKind,
  contractId: "",
  outsideSelectionKey: "",
  linkedCompanyEntityId: "",
  supplierName: "",
  legacyProjectName: "",
  amountYuan: "",
  occurredOn: chinaDateOnly(),
  evidenceReference: "",
  note: "",
  confirmationPassword: "",
  idempotencyKey: crypto.randomUUID()
});

const initialFormSnapshot = ref("");
function serializeFormSnapshot(): string {
  return JSON.stringify({
    projectId: form.projectId,
    sourceKind: form.sourceKind,
    contractId: form.contractId,
    outsideSelectionKey: form.outsideSelectionKey,
    linkedCompanyEntityId: form.linkedCompanyEntityId,
    supplierName: form.supplierName,
    legacyProjectName: form.legacyProjectName,
    amountYuan: form.amountYuan,
    occurredOn: form.occurredOn,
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

const projectOptions = computed(() =>
  (options.value?.projects ?? []).map((p) => ({
    label: `${p.name}（${p.code}）`,
    value: p.id
  }))
);

const insideContractOptions = computed(() =>
  (options.value?.insideContracts ?? []).map((c) => ({
    label: `${c.code || "无编号"} · ${c.name}（剩余可抵扣 ${formatYuanDisplay(c.remainingOffsettableYuan)}）`,
    value: c.id
  }))
);

const outsideContractOptions = computed(() =>
  (options.value?.outsideContracts ?? []).map((c) => ({
    label: `${c.code} · ${c.counterparty}（剩余可抵扣 ${formatYuanDisplay(c.remainingOffsettableYuan)}）`,
    value: c.selectionKey
  }))
);

const companyOptions = computed(() => [
  { label: "自动按合同签约主体 / 不指定", value: "" },
  ...(options.value?.companies ?? []).map((c) => ({
    label: c.name,
    value: c.id
  }))
]);

const selectedInsideContract = computed(
  () =>
    options.value?.insideContracts.find((c) => c.id === form.contractId) ?? null
);

const selectedOutsideContract = computed(
  () =>
    options.value?.outsideContracts.find(
      (c) => c.selectionKey === form.outsideSelectionKey
    ) ?? null
);

const selectedContractQuota = computed(() => {
  if (form.sourceKind === "inside_contract" && selectedInsideContract.value) {
    return {
      settled: selectedInsideContract.value.settledCostYuan,
      occupied: selectedInsideContract.value.occupiedOffsetYuan,
      remaining: selectedInsideContract.value.remainingOffsettableYuan
    };
  }
  if (form.sourceKind === "outside_contract" && selectedOutsideContract.value) {
    return {
      settled: selectedOutsideContract.value.settledCostYuan,
      occupied: selectedOutsideContract.value.occupiedOffsetYuan,
      remaining: selectedOutsideContract.value.remainingOffsettableYuan
    };
  }
  return null;
});

const directConfirmRequiresPassword = computed(
  () => !isResubmit.value && Boolean(options.value?.directConfirmRequiresPassword)
);

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!form.projectId) items.push("所属新项目");
  if (form.sourceKind === "inside_contract" && !form.contractId) items.push("关联表内合同");
  if (form.sourceKind === "outside_contract" && !form.outsideSelectionKey) items.push("关联表外合同");
  if (!form.legacyProjectName.trim()) items.push("所抵系统外老项目名称");
  if (!form.amountYuan.trim()) items.push("抵扣核销金额（元）");
  if (!form.occurredOn) items.push("核销发生日期");
  if (!form.evidenceReference.trim()) items.push("核对依据说明");
  if (directConfirmRequiresPassword.value && !form.confirmationPassword.trim()) {
    items.push("财务主管本人登录密码");
  }
  return items;
});

const actionBarAmountText = computed(() =>
  form.amountYuan.trim() ? formatYuanDisplay(form.amountYuan.trim()) : undefined
);

const primaryActionLabel = computed(() =>
  isDraftEdit.value
    ? "重新提交"
    : isResubmit.value
      ? "保存并重新提交复核"
      : directConfirmRequiresPassword.value
        ? "密码确认并直接核销生效"
        : "提交财务主管复核"
);

function handleActionBarSaveDraft() {
  if (isDraftEdit.value) {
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
  formKey: "contract_legacy_debt_offset",
  schemaVersion: 1,
  enabled: draftEnabled,
  autoRestoreFromRoute: false,
  isSubmitting: submitting,
  getSnapshot: () => {
    const projectName = options.value?.projects.find((p) => p.id === form.projectId)?.name ?? "";
    const detailLabel = form.legacyProjectName.trim() || form.supplierName.trim();
    const titleBase = projectName ? `${projectName} · 老项目旧欠抵扣` : "老项目旧欠抵扣";
    return {
      title: detailLabel ? `${titleBase}（${detailLabel}）` : titleBase,
      amountText: formatDraftAmountText(form.amountYuan),
      projectId: form.projectId || null,
      payload: {
        projectId: form.projectId,
        sourceKind: form.sourceKind,
        contractId: form.contractId,
        outsideSelectionKey: form.outsideSelectionKey,
        linkedCompanyEntityId: form.linkedCompanyEntityId,
        supplierName: form.supplierName,
        legacyProjectName: form.legacyProjectName,
        amountYuan: form.amountYuan,
        occurredOn: form.occurredOn,
        evidenceReference: form.evidenceReference,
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
    applyingDraftState.value = true;
    try {
      const savedProjectId = readDraftString(data, "projectId");
      if (savedProjectId) {
        if ((options.value?.projects ?? []).some((p) => p.id === savedProjectId)) {
          form.projectId = savedProjectId;
          await loadProjectOptions(savedProjectId);
        } else {
          form.projectId = "";
          warnings.push("原草稿所选新项目已不在当前可选列表，请重新选择所属新项目");
        }
      } else {
        form.projectId = "";
      }

      const rawSourceKind = readDraftString(data, "sourceKind", "inside_contract");
      form.sourceKind =
        rawSourceKind === "outside_contract" ? "outside_contract" : "inside_contract";

      const savedContractId = readDraftString(data, "contractId");
      const savedOutsideKey = readDraftString(data, "outsideSelectionKey");
      const savedCompanyId = readDraftString(data, "linkedCompanyEntityId");
      form.contractId = "";
      form.outsideSelectionKey = "";
      form.linkedCompanyEntityId = "";

      if (form.sourceKind === "inside_contract") {
        if (savedContractId) {
          if ((options.value?.insideContracts ?? []).some((c) => c.id === savedContractId)) {
            form.contractId = savedContractId;
          } else {
            warnings.push("原草稿所选表内合同已不在当前可抵扣列表，请重新选择关联合同");
          }
        }
        if (savedCompanyId) {
          if ((options.value?.companies ?? []).some((c) => c.id === savedCompanyId)) {
            form.linkedCompanyEntityId = savedCompanyId;
          } else {
            warnings.push("原草稿所选我方主体公司已不在当前可选列表，请重新确认");
          }
        }
      } else if (savedOutsideKey) {
        if (
          (options.value?.outsideContracts ?? []).some((c) => c.selectionKey === savedOutsideKey)
        ) {
          form.outsideSelectionKey = savedOutsideKey;
        } else {
          warnings.push("原草稿所选表外合同已不在当前可抵扣列表，请重新选择关联合同");
        }
      }

      form.supplierName = readDraftString(data, "supplierName");
      form.legacyProjectName = readDraftString(data, "legacyProjectName");
      form.amountYuan = readDraftString(data, "amountYuan");
      form.occurredOn = readDraftString(data, "occurredOn", chinaDateOnly());
      form.evidenceReference = readDraftString(data, "evidenceReference");
      form.note = readDraftString(data, "note");
      form.confirmationPassword = "";
      evidenceFile.value = extractDraftAttachmentMeta(draft.attachments, "evidence");

      await nextTick();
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
    form.projectId = "";
    form.sourceKind = "inside_contract";
    form.contractId = "";
    form.outsideSelectionKey = "";
    form.linkedCompanyEntityId = "";
    form.supplierName = "";
    form.legacyProjectName = "";
    form.amountYuan = "";
    form.occurredOn = chinaDateOnly();
    form.evidenceReference = "";
    form.note = "";
    form.confirmationPassword = "";
    form.idempotencyKey = crypto.randomUUID();
    evidenceFile.value = null;
    stagedEvidenceFiles.value = [];
    draftRecheckWarnings.value = [];
    submitError.value = "";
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

watch(
  () => form.projectId,
  async (nextProjectId, prevProjectId) => {
    if (applyingDraftState.value) return;
    if (!nextProjectId || nextProjectId === prevProjectId) return;
    await loadProjectOptions(nextProjectId);
  }
);

watch(
  () => form.contractId,
  () => {
    if (applyingDraftState.value) return;
    if (form.sourceKind !== "inside_contract") return;
    const hit = selectedInsideContract.value;
    if (!hit) return;
    if (!form.supplierName.trim()) form.supplierName = hit.counterparty;
    if (!form.linkedCompanyEntityId && hit.companyEntityId) {
      form.linkedCompanyEntityId = hit.companyEntityId;
    }
  }
);

watch(
  () => form.outsideSelectionKey,
  () => {
    if (applyingDraftState.value) return;
    if (form.sourceKind !== "outside_contract") return;
    const hit = selectedOutsideContract.value;
    if (!hit) return;
    if (!form.supplierName.trim()) form.supplierName = hit.counterparty;
  }
);

async function loadProjectOptions(projectId?: string) {
  loadingOptions.value = true;
  try {
    options.value = await fetchContractLegacyDebtOffsetOptions(projectId);
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "读取项目合同选项失败");
  } finally {
    loadingOptions.value = false;
  }
}

async function uploadContractLegacyDebtOffsetEvidenceWithCapability(
  projectId: string | undefined,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchContractLegacyDebtOffsetOptions(projectId);
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前岗位无权上传老项目旧欠抵扣佐证文件");
  return uploadContractLegacyDebtOffsetEvidence(file, idempotencyKey);
}

async function createContractLegacyDebtOffsetWithCapability(
  payload: Parameters<typeof createContractLegacyDebtOffset>[0]
) {
  const capability = await fetchContractLegacyDebtOffsetOptions(payload.projectId);
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前岗位无权提交老项目旧欠抵扣核销");
  return createContractLegacyDebtOffset(payload);
}

async function resubmitContractLegacyDebtOffsetWithCapability(
  id: string,
  payload: Parameters<typeof resubmitContractLegacyDebtOffset>[1]
) {
  const capability = await fetchContractLegacyDebtOffsetDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitContractLegacyDebtOffset(id, payload);
}

async function updateContractLegacyDebtOffsetDraftWithCapability(
  id: string,
  payload: Parameters<typeof updateContractLegacyDebtOffsetDraft>[1]
) {
  const capability = await fetchContractLegacyDebtOffsetDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许保存草稿");
  return updateContractLegacyDebtOffsetDraft(id, payload);
}

async function handleEvidenceFilesChange(files: UploadFile[]) {
  stagedEvidenceFiles.value = files;
  const latest = files[files.length - 1];
  const raw = latest?.raw as (File & { uploadRequestKey?: string }) | undefined;
  if (!(raw instanceof File)) return;
  const requestKey = raw.uploadRequestKey;
  uploading.value = true;
  submitError.value = "";
  try {
    evidenceFile.value = await uploadContractLegacyDebtOffsetEvidenceWithCapability(
      form.projectId || undefined,
      raw,
      crypto.randomUUID()
    );
    toastSuccess("佐证文件上传成功");
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "佐证文件上传失败");
  } finally {
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    uploading.value = false;
  }
}

function clearEvidenceFile() {
  evidenceFile.value = null;
  stagedEvidenceFiles.value = [];
}

function buildValidatedCommonPayload(requireCreatePassword: boolean) {
  submitError.value = "";
  if (!form.projectId) {
    submitError.value = "请选择所属新项目";
    return null;
  }
  let contractId: string | null = null;
  let affiliateContractFactId: string | null = null;
  if (form.sourceKind === "inside_contract") {
    contractId = form.contractId || null;
    if (!contractId) {
      submitError.value = "请选择关联的表内合同";
      return null;
    }
  } else {
    const sel = form.outsideSelectionKey;
    if (!sel) {
      submitError.value = "请选择关联的表外合同";
      return null;
    }
    if (sel.startsWith("affiliate_fact:")) {
      affiliateContractFactId = sel.slice("affiliate_fact:".length);
    } else if (sel.startsWith("contract:")) {
      contractId = sel.slice("contract:".length);
    }
  }

  if (!form.legacyProjectName.trim()) {
    submitError.value = "请填写所抵系统外老项目名称";
    return null;
  }
  if (!form.amountYuan.trim()) {
    submitError.value = "请填写抵扣核销金额";
    return null;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写抵扣核对依据说明";
    return null;
  }
  if (requireCreatePassword && directConfirmRequiresPassword.value && !form.confirmationPassword.trim()) {
    submitError.value = "财务主管本人提交将直接生效，请输入本人登录密码二次确认";
    return null;
  }

  return {
    projectId: form.projectId,
    sourceKind: form.sourceKind,
    contractId,
    affiliateContractFactId,
    linkedCompanyEntityId:
      form.sourceKind === "inside_contract"
        ? form.linkedCompanyEntityId || null
        : null,
    supplierName: form.supplierName.trim() || null,
    legacyProjectName: form.legacyProjectName.trim(),
    amountYuan: form.amountYuan.trim(),
    occurredOn: form.occurredOn,
    evidenceReference: form.evidenceReference.trim(),
    evidenceFileId: evidenceFile.value?.id ?? null,
    note: form.note.trim() || null
  };
}

async function saveEntityDraft() {
  if (!isDraftEdit.value || !editId.value) return;
  const common = buildValidatedCommonPayload(false);
  if (!common) return;
  savingEntityDraft.value = true;
  try {
    const updated = await updateContractLegacyDebtOffsetDraftWithCapability(
      editId.value,
      {
        expectedRevision: editRevision.value,
        ...common
      }
    );
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    initialFormSnapshot.value = serializeFormSnapshot();
    broadcastWorkItemsMutated(
      auth.user?.id,
      `/contract-legacy-debt-offsets/${updated.id}/draft`
    );
    toastSuccess("老项目旧欠抵扣草稿已保存");
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "保存核销草稿失败");
  } finally {
    savingEntityDraft.value = false;
  }
}

async function submit() {
  const common = buildValidatedCommonPayload(true);
  if (!common) return;

  submitting.value = true;
  try {
    const result = isResubmit.value && editId.value
      ? await resubmitContractLegacyDebtOffsetWithCapability(editId.value, {
          expectedRevision: editRevision.value,
          ...common
        })
      : await createContractLegacyDebtOffsetWithCapability({
          ...common,
          confirmationPassword: form.confirmationPassword.trim() || undefined,
          idempotencyKey: form.idempotencyKey
        });

    if (!isResubmit.value) {
      form.confirmationPassword = "";
      await formDraft.consumeDraft();
    } else {
      broadcastWorkItemsMutated(
        auth.user?.id,
        `/contract-legacy-debt-offsets/${result.id}/resubmit`
      );
    }
    unsavedGuard.markSubmitted();
    const confirmed = result.status === "confirmed";
    const projectName =
      options.value?.projects.find((p) => p.id === form.projectId)?.name ?? "";
    toastSuccess(
      confirmed
        ? "老项目旧欠抵扣核销已直接生效"
        : "老项目旧欠抵扣核销已提交，待财务主管复核"
    );
    submittedResult.value = {
      code: result.code,
      statusLabel: confirmed ? "已生效" : "待财务复核",
      statusTone: confirmed ? "success" : "primary",
      title: confirmed
        ? "老项目旧欠抵扣核销已直接生效"
        : "老项目旧欠抵扣核销已提交复核",
      subtitle: confirmed
        ? "已按三不改一精准原则直接生效并扣减新项目经营成本；如需核对凭证或冲销请前往详情页。"
        : "已提交财务主管复核，审核确认后将精准扣减新项目经营成本；您可在详情页跟进复核进度。",
      amountText: formatYuanDisplay(result.amountYuan || form.amountYuan.trim()),
      scopeLabel: projectName,
      payerName: form.legacyProjectName.trim(),
      payeeName: form.supplierName.trim(),
      approvalRoute: confirmed ? [] : ["制单提交", "财务主管复核确认"],
      smsTimingHint: confirmed
        ? "本单据已直接核销生效，无需等待审批短信通知；可点击下方「查看单据详情」查阅归档凭证。"
        : "本单据已进入待财务主管复核队列，财务主管可在资金与合同台账办理复核；可点击下方「查看单据详情」查看进度。",
      detailPath: `/合同管理/老项目旧欠抵扣/${encodeURIComponent(result.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "提交核销单失败");
  } finally {
    submitting.value = false;
  }
}

onMounted(async () => {
  loading.value = true;
  loadError.value = "";
  try {
    if (isResubmit.value && editId.value) {
      const detail = await fetchContractLegacyDebtOffsetDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      editStatus.value = detail.status;
      returnReasonBanner.value = detail.returnReason ?? "";
      form.projectId = detail.project.id;
      form.sourceKind = detail.sourceKind;
      form.contractId = detail.contractId ?? "";
      if (detail.sourceKind === "outside_contract") {
        form.outsideSelectionKey = detail.affiliateContractFactId
          ? `affiliate_fact:${detail.affiliateContractFactId}`
          : detail.contractId
            ? `contract:${detail.contractId}`
            : "";
      }
      form.linkedCompanyEntityId = detail.linkedCompanyEntityId ?? "";
      form.supplierName = detail.supplierName;
      form.legacyProjectName = detail.legacyProjectName;
      form.amountYuan = detail.amountYuan;
      form.occurredOn = detail.occurredOn;
      form.evidenceReference = detail.evidenceReference;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
      await loadProjectOptions(detail.project.id);
      initialFormSnapshot.value = serializeFormSnapshot();
    } else {
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await loadProjectOptions();
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        const qProjectId = readSingleRouteQuery(route.query, "projectId");
        const qContractId = readSingleRouteQuery(route.query, "contractId");
        const qSourceKind = readSingleRouteQuery(route.query, "sourceKind");
        if (
          qSourceKind === "inside_contract" ||
          qSourceKind === "outside_contract"
        ) {
          form.sourceKind = qSourceKind;
        }
        await loadProjectOptions(qProjectId || undefined);
        if (qProjectId) {
          form.projectId = qProjectId;
        }
        if (qContractId) {
          if (form.sourceKind === "inside_contract") {
            form.contractId = qContractId;
          } else {
            form.outsideSelectionKey = `contract:${qContractId}`;
          }
        }
        formDraft.markBaseline();
      }
    }
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "初始化老项目旧欠抵扣页面失败");
  } finally {
    loading.value = false;
  }
});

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
    :title="isDraftEdit ? `编辑老项目旧欠抵扣草稿（${editCode}）` : isResubmit ? `修改重提老项目旧欠抵扣（${editCode}）` : '发起老项目旧欠抵扣核销'"
    subtitle="三不改一精准：不修改合同纸面已结/已付，不动银行/现金余额，财务主管复核后精准扣减新项目经营成本。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? submittedResult.statusLabel : ''"
    :status-tone="submittedResult ? submittedResult.statusTone : 'default'"
    back-label="返回抵扣汇总台账"
    :busy="submitting || savingEntityDraft"
    :sticky-footer="!submittedResult && !loading && !loadError"
    @back="router.push('/合同管理/老项目旧欠抵扣')"
  >
    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-text="submittedResult.amountText"
      amount-label="抵扣核销金额"
      business-type-label="老项目旧欠抵扣核销"
      :scope-label="submittedResult.scopeLabel"
      payer-label="所抵老项目"
      :payer-name="submittedResult.payerName"
      payee-label="供应商 / 班组"
      :payee-name="submittedResult.payeeName"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续新建"
      :show-create-another="!isResubmit"
      secondary-action-label="返回抵扣汇总台账"
      secondary-action-to="/合同管理/老项目旧欠抵扣"
      @create-another="handleCreateAnother"
    />

    <template v-else>
    <t-alert
      v-if="returnReasonBanner"
      theme="warning"
      class="section-alert"
      :message="`退回原因：${returnReasonBanner}`"
    />
    <t-alert v-if="loadError" theme="error" class="section-alert" :message="loadError" />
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
        title="草稿恢复后已按最新合同可抵扣列表复检，请确认后再提交"
        :message="draftRecheckWarnings.join('；')"
      />
      <t-card :bordered="true">
        <t-form label-align="top" @submit="submit">
          <div class="form-grid">
            <t-form-item label="所属新项目" required>
              <t-select
                v-model="form.projectId"
                :options="projectOptions"
                filterable
                placeholder="请选择承载该合同的新项目"
              />
            </t-form-item>

            <t-form-item label="合同类型" required>
              <t-radio-group v-model="form.sourceKind">
                <t-radio-button value="inside_contract">表内合同</t-radio-button>
                <t-radio-button value="outside_contract">表外合同</t-radio-button>
              </t-radio-group>
            </t-form-item>

            <t-form-item
              v-if="form.sourceKind === 'inside_contract'"
              label="关联表内合同"
              required
            >
              <t-select
                v-model="form.contractId"
                :options="insideContractOptions"
                :loading="loadingOptions"
                filterable
                placeholder="请选择已生效表内下游合同"
              />
            </t-form-item>

            <t-form-item v-else label="关联表外合同" required>
              <t-select
                v-model="form.outsideSelectionKey"
                :options="outsideContractOptions"
                :loading="loadingOptions"
                filterable
                placeholder="请选择已确认表外合同"
              />
            </t-form-item>

            <t-form-item
              v-if="form.sourceKind === 'inside_contract'"
              label="归属我方主体公司（可选，表内自动带出）"
            >
              <t-select
                v-model="form.linkedCompanyEntityId"
                :options="companyOptions"
                filterable
              />
            </t-form-item>
          </div>

          <t-alert
            v-if="selectedContractQuota"
            theme="info"
            class="section-alert"
            :message="`本合同累计已确认结算成本 ${formatYuanDisplay(selectedContractQuota.settled)}，已占用冲减额 ${formatYuanDisplay(selectedContractQuota.occupied)}，剩余可抵扣上限 ${formatYuanDisplay(selectedContractQuota.remaining)}（超额将被系统拦截防止负成本）。`"
          />

          <div class="form-grid">
            <t-form-item label="所抵系统外老项目名称" required>
              <t-input
                v-model="form.legacyProjectName"
                placeholder="例如：XX县旧改工程（2021年老项目）"
                :maxlength="160"
              />
            </t-form-item>

            <t-form-item label="供应商 / 班组名称" required>
              <t-input
                v-model="form.supplierName"
                placeholder="自动带出合同相对方，可按实际核对"
                :maxlength="120"
              />
            </t-form-item>

            <t-form-item label="抵扣核销金额（元）" required>
              <JgMoneyInput
                v-model="form.amountYuan"
                unit="yuan"
                required
                :disabled="submitting"
                placeholder="请输入正数金额，最多两位小数"
                aria-label="抵扣核销金额（元）"
              />
            </t-form-item>

            <t-form-item label="核销发生日期" required>
              <t-date-picker
                v-model="form.occurredOn"
                value-type="YYYY-MM-DD"
                format="YYYY-MM-DD"
                class="full-width"
              />
            </t-form-item>
          </div>

          <t-form-item label="核对依据说明" required>
            <t-textarea
              v-model="form.evidenceReference"
              :autosize="{ minRows: 2, maxRows: 5 }"
              placeholder="请写明老项目旧欠确认依据、双方对账协议或老板批示要点"
              :maxlength="500"
            />
          </t-form-item>

          <t-form-item label="佐证附件（选传，私有加密存储）">
            <div v-if="evidenceFile" class="attached-file-row">
              <span>{{ evidenceFile.originalName }}</span>
              <t-popconfirm
                content="确定移除该佐证附件吗？"
                confirm-btn="确认移除"
                cancel-btn="取消"
                theme="danger"
                @confirm="clearEvidenceFile"
              >
                <t-button size="small" variant="text" theme="danger">
                  移除
                </t-button>
              </t-popconfirm>
            </div>
            <DurableFilePicker
              v-else
              ref="evidencePickerRef"
              :model-value="stagedEvidenceFiles"
              :owner="auth.user?.id || 'contract-legacy-debt-offset'"
              :scope="evidencePickerScope"
              accept=".pdf,.png,.jpg,.jpeg,.webp"
              :limit-bytes="20 * 1024 * 1024"
              :disabled="uploading || submitting"
              :run-mutation="runAttachmentMutation"
              @update:model-value="handleEvidenceFilesChange"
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
            v-if="directConfirmRequiresPassword"
            label="财务主管本人登录密码（本人提交将直接核销生效，须二次确认）"
            required
          >
            <t-input
              v-model="form.confirmationPassword"
              type="password"
              autocomplete="current-password"
              placeholder="请输入您的登录密码"
              data-testid="legacy-offset-password-input"
            />
          </t-form-item>

        </t-form>
      </t-card>
    </t-loading>
    </template>

    <template
      v-if="!submittedResult && !loading && !loadError"
      #footer
    >
      <JgFormActionBar
        :missing-count="missingRequiredItems.length"
        :missing-items="missingRequiredItems"
        :amount-text="actionBarAmountText"
        amount-label="抵扣核销金额"
        cancel-label="取消"
        draft-label="保存草稿"
        :show-draft="!isResubmit || isDraftEdit"
        :primary-label="primaryActionLabel"
        :busy="submitting || savingEntityDraft"
        :draft-loading="isDraftEdit ? savingEntityDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="uploading || savingEntityDraft || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="uploading || savingEntityDraft"
        :data-testid="isDraftEdit ? 'legacy-offset-save-draft-btn' : 'legacy-offset-submit-btn'"
        @cancel="router.push('/合同管理/老项目旧欠抵扣')"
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
.attached-file-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-width: 0;
  gap: var(--jg-space-sm);
}
</style>
