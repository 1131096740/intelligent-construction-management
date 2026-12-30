<script setup lang="ts">
import {
  chinaDateOnly,
  normalizeBusinessAmount,
  sumBusinessAmounts
} from "@jiangkong/shared-domain";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { formatUnknownApiError } from "../../api/error-message";
import {
  cancelOutboundLoanBackfill,
  createOutboundLoanBackfill,
  fetchOutboundLoanDetail,
  fetchOutboundLoanOptions,
  resubmitOutboundLoanBackfill,
  saveOutboundLoanBackfillDraft,
  uploadOutboundLoanEvidenceFile,
  type OutboundLoanBorrowerKind,
  type OutboundLoanDeductOpeningTreatment,
  type OutboundLoanFundingChannel,
  type OutboundLoanOptionsResponse,
  type OutboundLoanPrivateFile,
  type OutboundLoanStatus
} from "../../api/outbound-loan.api";
import BankFeeOptionalField from "../../components/BankFeeOptionalField.vue";
import FundSourceAutoPoolFieldset from "../../components/FundSourceAutoPoolFieldset.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgFileUploader, { type JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgSubmitResult from "../../components/JgSubmitResult.vue";
import { useServerFormDraft } from "../../composables/useServerFormDraft";
import { parseOptionalBankFeeYuanToCentsString } from "../../lib/bank-fee-input";
import { toastSuccess } from "../../lib/feedback-toast";
import { notifySaveDraftAndStartNextResult } from "../../lib/form-draft-next";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import {
  extractDraftAttachmentMeta,
  formatBackfillOpeningTreatmentLabel,
  formatDraftAmountText,
  readDraftBoolean,
  readDraftString
} from "../../lib/form-draft-helpers";
import {
  formatAccountBalanceYuan as formatLedgerMoney,
  formatTenThousandthsToDecimal,
  parseYuanToTenThousandths,
  useOutboundLoanDeductOpeningTreatment,
  type OutboundLoanDeductAccountContext
} from "./components/OutboundLoanFormHelpers";
import OutboundLoanBorrowerSelector from "./components/OutboundLoanBorrowerSelector.vue";

const route = useRoute();
const router = useRouter();

const editId = computed(() => (typeof route.params.id === "string" ? route.params.id : null));
const isResubmit = computed(() => Boolean(editId.value));
const loading = ref(true);
const submitting = ref(false);
const savingEntityDraft = ref(false);
const loadError = ref("");
const submitError = ref("");
const submittedResult = ref<{
  code: string;
  statusLabel: string;
  statusTone: "success" | "primary";
  title: string;
  subtitle: string;
  amountText: string;
  scopeLabel: string;
  borrowerName: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);

const editRevision = ref(1);
const editCode = ref("");
const editStatus = ref<OutboundLoanStatus | null>(null);
const isEntityDraft = computed(() => isResubmit.value && editStatus.value === "draft");
const returnReasonBanner = ref("");
const lockedResubmitTreatment = ref<OutboundLoanDeductOpeningTreatment | null>(null);
const options = ref<OutboundLoanOptionsResponse | null>(null);
const evidenceFiles = ref<JgUploaderFileItem[]>([]);
function setEvidenceFile(
  file: { id: string; originalName: string; mimeType?: string; sizeBytes?: number } | null
) {
  evidenceFiles.value = file
    ? [
        {
          id: `restored-${file.id}`,
          fileId: file.id,
          fileName: file.originalName,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          uploadState: "uploaded",
          uploadedInSession: false,
          canRemove: true
        }
      ]
    : [];
}
const evidenceFile = computed<OutboundLoanPrivateFile | null>({
  get() {
    const item = evidenceFiles.value.find((entry) => entry.fileId && entry.uploadState !== "failed");
    if (!item?.fileId) return null;
    return {
      id: item.fileId,
      originalName: item.fileName,
      mimeType: item.mimeType || "application/octet-stream",
      sizeBytes: item.sizeBytes ?? 0
    };
  },
  set(file) {
    setEvidenceFile(file);
  }
});
const uploading = computed(() =>
  evidenceFiles.value.some((entry) => entry.uploadState === "uploading")
);
const allocationInputs = reactive<Record<string, string>>({});
const manualSourceMode = ref(false);
const draftRecheckWarnings = ref<string[]>([]);
const applyingDraftState = ref(false);

const form = reactive({
  borrowerKind: "" as OutboundLoanBorrowerKind | "",
  borrowerBusinessPartyId: "",
  borrowerUserId: "",
  borrowerName: "",
  projectId: "",
  amountYuan: "",
  disbursedOn: chinaDateOnly(),
  expectedRepayOn: "",
  channelMode: "system" as "system" | "external",
  scopeKey: "",
  externalChannelLabel: "",
  openingTreatment: "included_in_opening" as OutboundLoanDeductOpeningTreatment,
  reason: "",
  interestNote: "",
  evidenceReference: "",
  note: "",
  bankFeeYuan: "",
  confirmationPassword: "",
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
    disbursedOn: form.disbursedOn,
    expectedRepayOn: form.expectedRepayOn,
    channelMode: form.channelMode,
    scopeKey: form.scopeKey,
    externalChannelLabel: form.externalChannelLabel,
    openingTreatment: form.openingTreatment,
    reason: form.reason,
    interestNote: form.interestNote,
    evidenceReference: form.evidenceReference,
    note: form.note,
    bankFeeYuan: form.bankFeeYuan,
    evidenceFileId: evidenceFile.value?.id ?? null,
    allocations: Object.entries(allocationInputs)
      .filter(([, value]) => value.trim())
      .sort(([a], [b]) => a.localeCompare(b))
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

const canSubmitForm = computed(() =>
  isResubmit.value ? true : Boolean(options.value?.canCreateBackfill)
);

const projectOptions = computed(() =>
  (options.value?.projects ?? []).map((item) => ({
    label: item.code ? `${item.name}（${item.code}）` : item.name,
    value: item.id
  }))
);

const selectableAccounts = computed(() => {
  const all = options.value?.accounts ?? [];
  if (isResubmit.value && lockedResubmitTreatment.value === "post_opening_deduct") {
    return all.filter((acc) => acc.backfillGovernance.canDeductPostOpening);
  }
  return all.filter(
    (acc) =>
      acc.backfillGovernance.canDeductPostOpening || acc.backfillGovernance.canRecordHistorical
  );
});

const accountOptions = computed(() =>
  selectableAccounts.value.map((acc) => ({
    label: `${acc.name}（最近核对 ${acc.asOfDate}）`,
    value: acc.scopeKey
  }))
);

const selectedAccountMeta = computed(
  () => selectableAccounts.value.find((item) => item.scopeKey === form.scopeKey) ?? null
);

const externalChannelPolicy = computed(
  () =>
    options.value?.externalChannel ?? {
      allowed: false,
      directConfirm: false,
      requiresPassword: false
    }
);

const canSelectExternalChannel = computed(
  () =>
    externalChannelPolicy.value.allowed &&
    !(isResubmit.value && lockedResubmitTreatment.value === "post_opening_deduct")
);

const fundingChannelRef = computed<OutboundLoanFundingChannel>(() => {
  if (form.channelMode === "external") return "external_channel";
  return selectedAccountMeta.value?.kind ?? "company";
});

const selectedAccountContext = computed<OutboundLoanDeductAccountContext | null>(() => {
  if (form.channelMode === "external") return null;
  const acc = selectedAccountMeta.value;
  if (!acc) return null;
  return {
    asOfDate: acc.asOfDate,
    balanceYuan: acc.balanceYuan,
    hasPendingCorrection: acc.hasPendingCorrection,
    hasAmbiguousHold: acc.hasAmbiguousHold,
    allowedOpeningTreatments: acc.backfillGovernance.allowedOpeningTreatments,
    canDeductPostOpening: acc.backfillGovernance.canDeductPostOpening,
    canRecordHistorical: acc.backfillGovernance.canRecordHistorical,
    directConfirmForPostOpening: acc.backfillGovernance.directConfirmForPostOpening,
    directConfirmForHistorical: acc.backfillGovernance.directConfirmForHistorical,
    requiresPasswordForPostOpening: acc.backfillGovernance.requiresPasswordForPostOpening,
    requiresPasswordForHistorical: acc.backfillGovernance.requiresPasswordForHistorical
  };
});

const disbursedOnRef = computed({
  get: () => form.disbursedOn,
  set: (value: string) => {
    form.disbursedOn = value;
  }
});

const openingTreatmentRef = computed({
  get: () => form.openingTreatment,
  set: (value: OutboundLoanDeductOpeningTreatment) => {
    form.openingTreatment = value;
  }
});

const openingPolicy = useOutboundLoanDeductOpeningTreatment({
  fundingChannel: fundingChannelRef,
  account: selectedAccountContext,
  externalChannelPolicy,
  occurredOn: disbursedOnRef,
  openingTreatment: openingTreatmentRef,
  isResubmit,
  lockedResubmitTreatment
});

const showBankFeeField = computed(
  () =>
    !isResubmit.value &&
    form.channelMode === "system" &&
    selectedAccountMeta.value?.kind === "company" &&
    form.openingTreatment === "post_opening_deduct" &&
    openingPolicy.willDirectConfirm.value
);

const draftEnabled = computed(() => !isResubmit.value);
const formDraft = useServerFormDraft({
  formKey: "outbound_loan_backfill",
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
    const channelLabel =
      form.channelMode === "external"
        ? form.externalChannelLabel.trim() || "外部渠道"
        : (selectedAccountMeta.value?.name ?? "");
    const titleBase = channelLabel ? `${channelLabel} · 补录已出借` : "补录已出借";
    const serializedAllocations: Record<string, string> = {};
    for (const [batchId, raw] of Object.entries(allocationInputs)) {
      if (typeof raw === "string" && raw.trim()) {
        serializedAllocations[batchId] = raw;
      }
    }
    return {
      title: borrowerLabel ? `${titleBase}（${borrowerLabel}）` : titleBase,
      amountText: formatDraftAmountText(form.amountYuan),
      projectId: form.projectId || null,
      scopeKey: form.channelMode === "system" ? (form.scopeKey || null) : null,
      payload: {
        borrowerKind: form.borrowerKind,
        borrowerBusinessPartyId: form.borrowerBusinessPartyId,
        borrowerUserId: form.borrowerUserId,
        borrowerName: form.borrowerName,
        projectId: form.projectId,
        amountYuan: form.amountYuan,
        disbursedOn: form.disbursedOn,
        expectedRepayOn: form.expectedRepayOn,
        channelMode: form.channelMode,
        scopeKey: form.scopeKey,
        externalChannelLabel: form.externalChannelLabel,
        openingTreatment: form.openingTreatment,
        reason: form.reason,
        interestNote: form.interestNote,
        evidenceReference: form.evidenceReference,
        note: form.note,
        bankFeeYuan: form.bankFeeYuan,
        manualSourceMode: manualSourceMode.value,
        allocationInputs: serializedAllocations,
        savedOpeningTreatment: form.openingTreatment,
        savedAnchorAsOfDate:
          form.channelMode === "system" ? (selectedAccountMeta.value?.asOfDate ?? null) : null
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
      form.borrowerBusinessPartyId = "";
      form.borrowerUserId = "";
      form.borrowerName = readDraftString(data, "borrowerName");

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
      } else if (form.borrowerKind === "person" && savedUserId) {
        if ((options.value?.employees ?? []).some((item) => item.id === savedUserId)) {
          form.borrowerUserId = savedUserId;
        } else {
          warnings.push("原草稿所选在职员工已不在当前列表，请核对借款人身份");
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
          warnings.push("原草稿所选关联项目已不在当前可选列表，请重新确认");
        }
      } else {
        form.projectId = "";
      }

      form.amountYuan = readDraftString(data, "amountYuan");
      form.disbursedOn = readDraftString(data, "disbursedOn", chinaDateOnly());
      form.expectedRepayOn = readDraftString(data, "expectedRepayOn");

      const rawChannelMode = readDraftString(data, "channelMode", "system");
      if (rawChannelMode === "external") {
        if (canSelectExternalChannel.value) {
          form.channelMode = "external";
        } else {
          form.channelMode = "system";
          warnings.push("当前账号权限不可使用非系统外部渠道，已切换为系统资金账户");
        }
      } else {
        form.channelMode = "system";
      }

      const savedScopeKey = readDraftString(data, "scopeKey");
      if (form.channelMode === "system") {
        if (savedScopeKey) {
          if (selectableAccounts.value.some((acc) => acc.scopeKey === savedScopeKey)) {
            form.scopeKey = savedScopeKey;
          } else {
            form.scopeKey = "";
            warnings.push("原草稿所选出款资金账户已失效或不在当前可用列表，请重新选择账户");
          }
        } else {
          form.scopeKey = "";
        }
        form.externalChannelLabel = "";
      } else {
        form.scopeKey = "";
        form.externalChannelLabel = readDraftString(data, "externalChannelLabel");
      }

      const savedTreatment = readDraftString(
        data,
        "savedOpeningTreatment",
        readDraftString(data, "openingTreatment", "included_in_opening")
      );
      if (savedTreatment === "included_in_opening" || savedTreatment === "post_opening_deduct") {
        form.openingTreatment = savedTreatment;
      }

      form.reason = readDraftString(data, "reason");
      form.interestNote = readDraftString(data, "interestNote");
      form.evidenceReference = readDraftString(data, "evidenceReference");
      form.note = readDraftString(data, "note");
      form.bankFeeYuan = readDraftString(data, "bankFeeYuan");
      form.confirmationPassword = "";
      setEvidenceFile(extractDraftAttachmentMeta(draft.attachments, "evidence"));

      for (const key of Object.keys(allocationInputs)) delete allocationInputs[key];
      manualSourceMode.value = readDraftBoolean(data, "manualSourceMode", false);
      const rawAllocations = data.allocationInputs;
      if (
        form.channelMode === "system" &&
        rawAllocations &&
        typeof rawAllocations === "object" &&
        !Array.isArray(rawAllocations)
      ) {
        const eligibleIds = new Set(eligibleSources.value.map((source) => source.id));
        let droppedCount = 0;
        for (const [batchId, rawVal] of Object.entries(rawAllocations as Record<string, unknown>)) {
          if (typeof rawVal !== "string" || !rawVal.trim()) continue;
          if (eligibleIds.has(batchId)) {
            allocationInputs[batchId] = rawVal;
          } else {
            droppedCount += 1;
          }
        }
        if (droppedCount > 0) {
          warnings.push("原草稿中部分资金来源批次余额已变化或已耗尽，请重新核对来源批次分摊");
        }
      }

      await nextTick();

      if (form.channelMode === "system") {
        const currentAsOfDate = selectedAccountMeta.value?.asOfDate ?? null;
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
            `出款账户最近余额核对日已由 ${savedAnchorAsOfDate} 更新为 ${currentAsOfDate}，请复核出借日期与余额口径`
          );
        }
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
    let refreshError = "";
    try {
      options.value = await fetchOutboundLoanOptions();
    } catch (failure) {
      refreshError = formatUnknownApiError(failure, "刷新最新出款账户与来源批次选项失败，请重试");
    }
    form.borrowerKind = "";
    form.borrowerBusinessPartyId = "";
    form.borrowerUserId = "";
    form.borrowerName = "";
    form.projectId = "";
    form.amountYuan = "";
    form.disbursedOn = chinaDateOnly();
    form.expectedRepayOn = "";
    form.channelMode =
      selectableAccounts.value.length > 0
        ? "system"
        : externalChannelPolicy.value.allowed
          ? "external"
          : "system";
    form.scopeKey =
      selectableAccounts.value.length === 1 ? selectableAccounts.value[0]!.scopeKey : "";
    form.externalChannelLabel = "";
    form.openingTreatment = "included_in_opening";
    form.reason = "";
    form.interestNote = "";
    form.evidenceReference = "";
    form.note = "";
    form.bankFeeYuan = "";
    form.confirmationPassword = "";
    form.idempotencyKey = crypto.randomUUID();
    manualSourceMode.value = false;
    for (const key of Object.keys(allocationInputs)) delete allocationInputs[key];
    setEvidenceFile(null);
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

const eligibleSources = computed(() => {
  if (form.channelMode !== "system" || !selectedAccountMeta.value) return [];
  return selectedAccountMeta.value.sources.filter((source) => {
    const units = parseYuanToTenThousandths(source.amountYuan);
    return units !== null && units > 0n && !source.isPendingAllocated;
  });
});

const pendingAllocatedSourceCount = computed(() => {
  if (form.channelMode !== "system" || !selectedAccountMeta.value) return 0;
  return selectedAccountMeta.value.sources.filter((source) => source.isPendingAllocated).length;
});

const targetAmountUnits = computed(() =>
  parseYuanToTenThousandths(normalizedPositiveAmount.value ?? "")
);

const totalAllocatedUnits = computed(() => {
  let total = 0n;
  for (const source of eligibleSources.value) {
    const units = parseYuanToTenThousandths(allocationInputs[source.id] ?? "");
    if (units !== null && units > 0n) total += units;
  }
  return total;
});

const allocationRemainingUnits = computed(() => {
  if (targetAmountUnits.value === null) return null;
  return targetAmountUnits.value - totalAllocatedUnits.value;
});

function sourceProjectTag(source: { projectStatus: string }): string {
  if (source.projectStatus === "project") return "项目专款";
  if (source.projectStatus === "company_daily") return "公司日常";
  return "项目待核对";
}

function syncSingleEligibleSource() {
  if (form.channelMode !== "system" || form.openingTreatment !== "post_opening_deduct") return;
  const eligible = eligibleSources.value;
  const eligibleIds = new Set(eligible.map((item) => item.id));
  for (const key of Object.keys(allocationInputs)) {
    if (!eligibleIds.has(key)) delete allocationInputs[key];
  }
  if (eligible.length === 1 && normalizedPositiveAmount.value) {
    const onlySource = eligible[0]!;
    const sourceUnits = parseYuanToTenThousandths(onlySource.amountYuan) ?? 0n;
    const amountUnits = targetAmountUnits.value ?? 0n;
    if (amountUnits > 0n && amountUnits <= sourceUnits) {
      allocationInputs[onlySource.id] = normalizedPositiveAmount.value;
    }
  }
}

function autoDistributeSources() {
  const target = targetAmountUnits.value;
  if (!target || target <= 0n) return;
  for (const key of Object.keys(allocationInputs)) delete allocationInputs[key];
  let remaining = target;
  for (const source of eligibleSources.value) {
    if (remaining <= 0n) break;
    const available = parseYuanToTenThousandths(source.amountYuan) ?? 0n;
    if (available <= 0n) continue;
    const take = available < remaining ? available : remaining;
    allocationInputs[source.id] = formatTenThousandthsToDecimal(take);
    remaining -= take;
  }
}

watch(
  [() => form.channelMode, () => form.scopeKey, () => form.openingTreatment, normalizedPositiveAmount],
  () => {
    if (applyingDraftState.value) return;
    if (form.channelMode === "external") {
      for (const key of Object.keys(allocationInputs)) delete allocationInputs[key];
      return;
    }
    syncSingleEligibleSource();
  }
);

async function uploadCreateBackfillEvidenceWithCapability(file: File, idempotencyKey: string) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canCreateBackfill;
  if (!operationAllowed) throw new Error("当前岗位无权上传补录已出借凭证附件");
  return uploadOutboundLoanEvidenceFile(file, idempotencyKey);
}

async function uploadResubmitBackfillEvidenceWithCapability(
  id: string,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canResubmitBackfill;
  if (!operationAllowed) throw new Error("当前补录单状态或岗位无权上传凭证附件");
  return uploadOutboundLoanEvidenceFile(file, idempotencyKey);
}

async function createBackfillWithCapability(
  payload: Parameters<typeof createOutboundLoanBackfill>[0]
) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canCreateBackfill;
  if (!operationAllowed) throw new Error("当前岗位无权登记补录已出借");
  return createOutboundLoanBackfill(payload);
}

async function saveBackfillDraftWithCapability(
  id: string,
  payload: Parameters<typeof saveOutboundLoanBackfillDraft>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canEditBackfillDraft;
  if (!operationAllowed) throw new Error("当前补录单状态或岗位不允许保存草稿");
  return saveOutboundLoanBackfillDraft(id, payload);
}

async function cancelBackfillDraftWithCapability(
  id: string,
  payload: Parameters<typeof cancelOutboundLoanBackfill>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canCancelBackfill;
  if (!operationAllowed) throw new Error("当前补录单状态或岗位不允许放弃草稿");
  return cancelOutboundLoanBackfill(id, payload);
}

async function resubmitBackfillWithCapability(
  id: string,
  payload: Parameters<typeof resubmitOutboundLoanBackfill>[1]
) {
  const capability = await fetchOutboundLoanDetail(id);
  const operationAllowed = capability.canResubmitBackfill;
  if (!operationAllowed) throw new Error("当前补录单状态或岗位不允许重新提交");
  return resubmitOutboundLoanBackfill(id, payload);
}

async function handleEvidenceUpload(file: File, { idempotencyKey }: { idempotencyKey: string }) {
  submitError.value = "";
  const uploaded = editId.value
    ? await uploadResubmitBackfillEvidenceWithCapability(editId.value, file, idempotencyKey)
    : await uploadCreateBackfillEvidenceWithCapability(file, idempotencyKey);
  toastSuccess(`已上传凭证：${uploaded.originalName}`);
  return {
    fileId: uploaded.id,
    fileName: uploaded.originalName,
    mimeType: uploaded.mimeType,
    sizeBytes: uploaded.sizeBytes
  };
}

function buildValidatedSourceAllocations(
  expectedAmountYuan: string
): Array<{ sourceBatchId: string; amountYuan: string }> {
  const lines: Array<{ sourceBatchId: string; amountYuan: string }> = [];
  for (const source of eligibleSources.value) {
    const raw = (allocationInputs[source.id] ?? "").trim();
    if (!raw) continue;
    let normalized: string | null = null;
    try {
      normalized = normalizeBusinessAmount(raw);
    } catch {
      normalized = null;
    }
    if (!normalized || normalized === "0.0000") {
      throw new Error(`资金来源批次「${source.sourceName || "未命名来源"}」的分摊金额无效`);
    }
    const lineUnits = parseYuanToTenThousandths(normalized);
    const maxUnits = parseYuanToTenThousandths(source.amountYuan);
    if (lineUnits === null || maxUnits === null || lineUnits > maxUnits) {
      throw new Error(`资金来源批次「${source.sourceName || "未命名来源"}」分摊金额超过可用余额`);
    }
    lines.push({ sourceBatchId: source.id, amountYuan: normalized });
  }
  if (!lines.length || sumBusinessAmounts(lines.map((line) => line.amountYuan)) !== expectedAmountYuan) {
    throw new Error("核对后扣减余额时，各资金来源批次分摊合计必须严格等于本次补录金额");
  }
  return lines;
}

function buildBackfillSubmitPayload():
  | {
      basePayload: Omit<Parameters<typeof resubmitOutboundLoanBackfill>[1], "expectedRevision">;
      bankFeeCents: string | undefined;
    }
  | null {
  submitError.value = "";
  if (!canSubmitForm.value) {
    submitError.value = "当前岗位无权登记补录已出借";
    return null;
  }
  if (!form.borrowerKind) {
    submitError.value = "请选择借款人类型";
    return null;
  }
  if (form.borrowerKind === "construction_enterprise" && !form.borrowerBusinessPartyId) {
    submitError.value = "请从施工企业资料库中选择施工企业";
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

  const normalizedAmount = normalizedPositiveAmount.value;
  if (!normalizedAmount) {
    submitError.value = "请填写大于 0 的原出借金额（最多保留四位小数）";
    return null;
  }
  if (!form.disbursedOn) {
    submitError.value = "请选择实际出借日期";
    return null;
  }
  if (form.channelMode === "system" && !selectedAccountMeta.value) {
    submitError.value = "请选择实际出款的系统资金账户";
    return null;
  }
  if (form.channelMode === "external" && !form.externalChannelLabel.trim()) {
    submitError.value = "请填写非系统历史外部出款渠道说明";
    return null;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return null;
  }

  let sourceAllocations: Array<{ sourceBatchId: string; amountYuan: string }> | undefined;
  let autoAllocateSources = false;
  if (form.channelMode === "system" && form.openingTreatment === "post_opening_deduct") {
    if (!manualSourceMode.value) {
      if (eligibleSources.value.length === 0) {
        submitError.value = "所选资金账户当前没有可直接扣减的可用资金来源批次，请核对账户余额";
        return null;
      }
      autoAllocateSources = true;
    } else {
      try {
        sourceAllocations = buildValidatedSourceAllocations(normalizedAmount);
      } catch (failure) {
        submitError.value = formatUnknownApiError(failure, "请核对资金来源批次分摊");
        return null;
      }
    }
  }

  let bankFeeCents: string | undefined;
  try {
    bankFeeCents = parseOptionalBankFeeYuanToCentsString(form.bankFeeYuan, showBankFeeField.value);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "随单银行手续费金额无效");
    return null;
  }

  if (!form.reason.trim()) {
    submitError.value = "请填写借款事由（必填）";
    return null;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写实际出款核对文字依据（必填）";
    return null;
  }

  const fundingChannel = fundingChannelRef.value;
  const expectedRegistrationId =
    fundingChannel !== "external_channel" && form.openingTreatment === "post_opening_deduct"
      ? (selectedAccountMeta.value?.currentRegistrationId ?? undefined)
      : undefined;

  const basePayload = {
    borrowerKind: form.borrowerKind,
    ...(form.borrowerBusinessPartyId
      ? { borrowerBusinessPartyId: form.borrowerBusinessPartyId }
      : {}),
    ...(form.borrowerUserId ? { borrowerUserId: form.borrowerUserId } : {}),
    ...(form.borrowerName.trim() ? { borrowerName: form.borrowerName.trim() } : {}),
    ...(form.projectId ? { projectId: form.projectId } : {}),
    amountYuan: normalizedAmount,
    disbursedOn: form.disbursedOn,
    ...(form.expectedRepayOn ? { expectedRepayOn: form.expectedRepayOn } : {}),
    fundingChannel,
    openingTreatment: form.openingTreatment,
    ...(fundingChannel !== "external_channel" ? { scopeKey: form.scopeKey } : {}),
    ...(fundingChannel === "external_channel"
      ? { externalChannelLabel: form.externalChannelLabel.trim() }
      : {}),
    ...(expectedRegistrationId ? { expectedRegistrationId } : {}),
    ...(autoAllocateSources ? { autoAllocateSources: true } : sourceAllocations ? { sourceAllocations } : {}),
    reason: form.reason.trim(),
    ...(form.interestNote.trim() ? { interestNote: form.interestNote.trim() } : {}),
    evidenceReference: form.evidenceReference.trim(),
    ...(evidenceFile.value ? { evidenceFileId: evidenceFile.value.id } : {}),
    ...(form.note.trim() ? { note: form.note.trim() } : {})
  };
  return { basePayload, bankFeeCents };
}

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

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!form.borrowerKind) items.push("借款人类型");
  if (form.borrowerKind === "construction_enterprise" && !form.borrowerBusinessPartyId) {
    items.push("施工企业");
  }
  if (form.borrowerKind === "person" && !form.borrowerUserId && !form.borrowerName.trim()) {
    items.push("借款人姓名");
  }
  if (form.borrowerKind === "other" && !form.borrowerName.trim()) {
    items.push("外部单位名称");
  }
  if (!normalizedPositiveAmount.value) items.push("原出借本金全额");
  if (!form.disbursedOn) items.push("实际出借日期");
  if (form.channelMode === "system" && !form.scopeKey) items.push("实际出款资金账户");
  if (form.channelMode === "external" && !form.externalChannelLabel.trim()) {
    items.push("非系统外部出款渠道说明");
  }
  if (!form.reason.trim()) items.push("借款事由");
  if (!form.evidenceReference.trim()) items.push("实际出款核对文字依据");
  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    items.push("本人当前登录密码二次确认");
  }
  return items;
});

const actionBarAmountText = computed(() =>
  form.amountYuan.trim() ? formatLedgerMoney(form.amountYuan.trim()) : undefined
);

const primaryActionLabel = computed(() =>
  isResubmit.value
    ? "保存并重新提交财务主管复核"
    : openingPolicy.willDirectConfirm.value
      ? "确认补录并立即生效"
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

async function saveEntityDraft() {
  if (!isEntityDraft.value || !editId.value) return;
  const built = buildBackfillSubmitPayload();
  if (!built) return;
  savingEntityDraft.value = true;
  try {
    const updated = await saveBackfillDraftWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      ...built.basePayload
    });
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    initialFormState.value = serializeFormState();
    toastSuccess(`补录草稿 ${updated.code} 已保存`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "补录草稿保存失败，请核对后重试");
  } finally {
    savingEntityDraft.value = false;
  }
}

async function abandonEntityDraft() {
  if (!isEntityDraft.value || !editId.value) return;
  submitting.value = true;
  submitError.value = "";
  try {
    const updated = await cancelBackfillDraftWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      cancelReason: "制单人主动放弃草稿"
    });
    unsavedGuard.markSubmitted();
    toastSuccess(`已放弃补录草稿 ${updated.code}`);
    await router.replace(`/借款总台账/补录已出借/${encodeURIComponent(updated.id)}`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "放弃草稿失败，请刷新后重试");
  } finally {
    submitting.value = false;
  }
}

async function submit() {
  const built = buildBackfillSubmitPayload();
  if (!built) return;
  const { basePayload, bankFeeCents } = built;

  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    submitError.value = "该笔补录已出借将一步生效，请输入本人当前登录密码二次确认";
    return;
  }

  submitting.value = true;
  try {
    const channelLabel =
      form.channelMode === "external"
        ? form.externalChannelLabel.trim() || "非系统外部渠道"
        : (selectedAccountMeta.value?.name ?? "");

    if (isResubmit.value && editId.value) {
      const updated = await resubmitBackfillWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        ...basePayload
      });
      unsavedGuard.markSubmitted();
      toastSuccess(`补录已出借 ${updated.code} 已修改并重新提交财务主管复核`);
      submittedResult.value = {
        code: updated.code,
        statusLabel: "待财务复核",
        statusTone: "primary",
        title: "补录已出借已重新提交复核",
        subtitle: "已提交财务主管复核，审核确认后将正式计入对外出借台账；可前往详情页跟进进度。",
        amountText: formatLedgerMoney(basePayload.amountYuan),
        scopeLabel: channelLabel,
        borrowerName: currentBorrowerLabel.value,
        approvalRoute: ["修改重提", "财务主管复核确认"],
        smsTimingHint: "本单据已进入待财务主管复核队列，财务主管可在借款总台账办理复核；可点击下方「查看单据详情」查阅。",
        detailPath: `/借款总台账/补录已出借/${encodeURIComponent(updated.id)}`
      };
      return;
    }

    const passwordToSubmit = openingPolicy.requiresPasswordForCreate.value
      ? form.confirmationPassword
      : undefined;
    form.confirmationPassword = "";

    const created = await createBackfillWithCapability({
      ...basePayload,
      ...(passwordToSubmit ? { confirmationPassword: passwordToSubmit } : {}),
      ...(bankFeeCents ? { bankFeeCents } : {}),
      idempotencyKey: form.idempotencyKey
    });
    await formDraft.consumeDraft();
    unsavedGuard.markSubmitted();
    const confirmed = created.status === "confirmed";
    toastSuccess(
      confirmed
        ? `补录已出借 ${created.code} 已直接确认生效`
        : `补录已出借 ${created.code} 已提交财务主管复核`
    );
    submittedResult.value = {
      code: created.code,
      statusLabel: confirmed ? "已生效" : "待财务复核",
      statusTone: confirmed ? "success" : "primary",
      title: confirmed ? "补录已出借已直接生效" : "补录已出借已提交复核",
      subtitle: confirmed
        ? "已直接确认生效，借款人对外出借台账与资金明细已同步更新；如需查验凭证或冲销请前往详情页。"
        : "已提交财务主管复核，审核确认后正式生效入账；您可在详情页跟进进度。",
      amountText: formatLedgerMoney(basePayload.amountYuan),
      scopeLabel: channelLabel,
      borrowerName: currentBorrowerLabel.value,
      approvalRoute: confirmed ? [] : ["制单提交", "财务主管复核确认"],
      smsTimingHint: confirmed
        ? "本单据已直接生效入账，无需等待审批短信通知；可点击下方「查看单据详情」查阅归档凭证。"
        : "本单据已进入待财务主管复核队列，财务主管可在借款总台账办理复核；可点击下方「查看单据详情」跟进进度。",
      detailPath: `/借款总台账/补录已出借/${encodeURIComponent(created.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "补录已出借提交失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}

let initRequestSeq = 0;

async function initPage() {
  const requestSeq = ++initRequestSeq;
  const targetEditId = editId.value;
  loading.value = true;
  loadError.value = "";
  try {
    const fetchedOptions = await fetchOutboundLoanOptions();
    if (requestSeq !== initRequestSeq || targetEditId !== editId.value) return;
    options.value = fetchedOptions;
    if (targetEditId) {
      const detail = await fetchOutboundLoanDetail(targetEditId);
      if (requestSeq !== initRequestSeq || targetEditId !== editId.value) return;
      applyingDraftState.value = true;
      try {
        editRevision.value = detail.revision;
        editCode.value = detail.code;
        editStatus.value = detail.status;
        returnReasonBanner.value = detail.returnReason ?? "";
        lockedResubmitTreatment.value = detail.openingTreatment;
        form.borrowerKind = detail.borrowerKind;
        form.borrowerBusinessPartyId = detail.borrowerBusinessPartyId ?? "";
        form.borrowerUserId = detail.borrowerUserId ?? "";
        form.borrowerName = detail.borrowerNameSnapshot;
        form.projectId = detail.projectId ?? "";
        form.amountYuan = detail.amountYuan;
        form.disbursedOn = detail.disbursedOn ?? chinaDateOnly();
        form.expectedRepayOn = detail.expectedRepayOn ?? "";
        form.openingTreatment = detail.openingTreatment ?? "included_in_opening";
        if (detail.fundingChannel === "external_channel") {
          form.channelMode = "external";
          form.scopeKey = "";
          form.externalChannelLabel = detail.externalChannelLabel ?? "";
        } else {
          form.channelMode = "system";
          form.scopeKey = detail.scopeKey ?? "";
          form.externalChannelLabel = "";
        }
        form.reason = detail.reason;
        form.interestNote = detail.interestNote ?? "";
        form.evidenceReference = detail.evidenceReference ?? "";
        form.note = detail.note ?? "";
        setEvidenceFile(detail.evidenceFile);
        for (const key of Object.keys(allocationInputs)) delete allocationInputs[key];
        let restoredAllocations = 0;
        for (const alloc of detail.backfillAllocations) {
          if (eligibleSources.value.some((s) => s.id === alloc.sourceBatchId)) {
            allocationInputs[alloc.sourceBatchId] = alloc.amountYuan;
            restoredAllocations += 1;
          }
        }
        manualSourceMode.value = restoredAllocations > 0;
        await nextTick();
      } finally {
        applyingDraftState.value = false;
      }
    } else {
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        const accounts = selectableAccounts.value;
        const queryAccount = readSingleRouteQuery(route.query, "account");
        if (queryAccount && accounts.some((acc) => acc.scopeKey === queryAccount)) {
          form.channelMode = "system";
          form.scopeKey = queryAccount;
        } else if (accounts.length > 0) {
          form.channelMode = "system";
          if (accounts.length === 1) form.scopeKey = accounts[0]!.scopeKey;
        } else if (options.value.externalChannel.allowed) {
          form.channelMode = "external";
        }
        formDraft.markBaseline();
      }
    }
    if (requestSeq !== initRequestSeq || targetEditId !== editId.value) return;
    initialFormState.value = serializeFormState();
  } catch (failure) {
    if (requestSeq !== initRequestSeq || targetEditId !== editId.value) return;
    loadError.value = formatUnknownApiError(failure, "补录已出借选项读取失败，请刷新重试");
  } finally {
    if (requestSeq === initRequestSeq) {
      loading.value = false;
    }
  }
}

watch(() => form.scopeKey, () => {
  if (applyingDraftState.value) return;
  manualSourceMode.value = false;
});

watch(
  () => readSingleRouteQuery(route.query, "draftId"),
  (queryDraftId) => {
    if (loading.value || isResubmit.value || !queryDraftId) return;
    if (queryDraftId === formDraft.draftId.value) return;
    void formDraft.restoreFromDraftId(queryDraftId);
  }
);
const backfillAutoPoolSources = computed(() =>
  eligibleSources.value.map((source) => ({
    id: source.id,
    label: source.sourceName || "待核对来源",
    subLabel: sourceProjectTag(source),
    amountYuan: source.amountYuan
  }))
);
const backfillAllocationsModel = computed<Record<string, string>>({
  get: () => allocationInputs,
  set: (next) => {
    for (const key of Object.keys(allocationInputs)) delete allocationInputs[key];
    Object.assign(allocationInputs, next);
  }
});

onMounted(initPage);
onBeforeUnmount(() => {
  initRequestSeq += 1;
});
</script>

<template>
  <JgActionPageShell
    :title="isEntityDraft ? '编辑补录已出借草稿' : isResubmit ? '修改并重新提交补录已出借' : '补录已出借'"
    subtitle="用于补录系统启用前历史旧账或线下已放款的对外出借（按原借出全额补录，已收回部分请另走「登记收回本金」）；免管理层事前审批，执行系统自动核对锁定与双轨财务把关。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? submittedResult.statusLabel : ''"
    :status-tone="submittedResult ? submittedResult.statusTone : 'default'"
    :back-to="isResubmit && editId ? `/借款总台账/补录已出借/${encodeURIComponent(editId)}` : '/借款总台账'"
    :back-label="isResubmit ? '返回补录详情' : '返回借款总台账'"
    :busy="submitting || savingEntityDraft"
    :sticky-footer="!submittedResult && !loading && !loadError"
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
      amount-label="原出借本金"
      business-type-label="补录已出借"
      :scope-label="submittedResult.scopeLabel"
      payee-label="借款人"
      :payee-name="submittedResult.borrowerName"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续补录"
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
      message="当前岗位无权登记补录已出借（仅限财务主管、出纳、综合部主管及公共现金保管人办理）。"
    />

    <t-alert
      v-if="isEntityDraft"
      theme="info"
      title="当前正在编辑已撤回的补录已出借草稿"
      message="您可随时点击「保存草稿」暂存修改，或直接点击「保存并重新提交财务主管复核」重新送审，也可放弃本草稿（注：随单银行手续费仍由财务主管复核扣款时登记）。"
    />

    <t-alert
      v-if="isResubmit && returnReasonBanner"
      theme="warning"
      :title="`财务主管退回原因：${returnReasonBanner}`"
      :message="
        lockedResubmitTreatment === 'post_opening_deduct'
          ? '本退回单原口径为「核对后实付（扣减当前余额）」，重提时须保持核对日及之后日期并重新核对资金来源批次；若口径有误，请返回详情页先「放弃退回单」再另起新单。'
          : '本退回单原口径为「已含当前核对余额 / 外部渠道（不动系统余额）」，重提时不可改为扣余额；若实为核对日后扣余额出款，请返回详情页先「放弃退回单」再另起新单。'
      "
    />

    <div
      v-if="!loading && !loadError"
      class="outbound-loan-backfill-form"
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
            @click="handleSaveDraftAndStartNext"
          >
            存稿并录下一笔
          </t-button>
        </template>
      </JgFormDraftBar>
      <t-alert
        v-if="draftRecheckWarnings.length"
        theme="warning"
        title="草稿恢复后已按最新账户核对日与借款人信息复检，请确认后再提交"
        :message="draftRecheckWarnings.join('；')"
      />
      <t-card
        title="一、借款人、原出借金额与项目归属"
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

        <div class="outbound-loan-backfill-form__grid">
          <div class="outbound-loan-backfill-form__field">
            <label class="outbound-loan-backfill-form__label">原出借本金全额（元，必填）</label>
            <JgMoneyInput
              v-model="form.amountYuan"
              unit="yuan"
              :max-decimals="4"
              required
              placeholder="例如 80000.00"
              :disabled="submitting || !canSubmitForm"
              aria-label="原出借本金全额（元）"
            />
          </div>

          <div class="outbound-loan-backfill-form__field">
            <label class="outbound-loan-backfill-form__label">关联项目（选填，留空为公司层面出借）</label>
            <t-select
              v-model="form.projectId"
              :options="projectOptions"
              filterable
              clearable
              placeholder="选填：与具体项目相关的可关联方便复盘"
              :disabled="submitting || !canSubmitForm"
            />
          </div>

          <div class="outbound-loan-backfill-form__field">
            <label class="outbound-loan-backfill-form__label">约定归还日期（选填）</label>
            <t-date-picker
              v-model="form.expectedRepayOn"
              value-type="YYYY-MM-DD"
              clearable
              placeholder="选填：逾期将在总台账标红"
              :disabled="submitting || !canSubmitForm"
            />
          </div>
        </div>
      </t-card>

      <t-card
        title="二、出款渠道、实际出借日期与余额口径核对"
        :bordered="true"
      >
        <div class="outbound-loan-backfill-form__field">
          <label class="outbound-loan-backfill-form__label">实际出款渠道（必填）</label>
          <t-radio-group
            v-model="form.channelMode"
            :disabled="submitting || !canSubmitForm"
          >
            <t-radio
              value="system"
              :disabled="selectableAccounts.length === 0"
            >
              系统资金账户（公司对公户 / 公共现金）
            </t-radio>
            <t-radio
              value="external"
              :disabled="!canSelectExternalChannel"
            >
              非系统登记渠道 / 历史外部出款（永不动系统账户余额）
            </t-radio>
          </t-radio-group>
        </div>

        <div class="outbound-loan-backfill-form__grid">
          <div
            v-if="form.channelMode === 'system'"
            class="outbound-loan-backfill-form__field"
          >
            <label class="outbound-loan-backfill-form__label">实际出款资金账户（必填）</label>
            <t-select
              v-model="form.scopeKey"
              :options="accountOptions"
              placeholder="选择公共现金或启用中的公司对公户"
              :disabled="submitting || !canSubmitForm"
            />
          </div>

          <div
            v-else
            class="outbound-loan-backfill-form__field"
          >
            <label class="outbound-loan-backfill-form__label">非系统外部出款渠道说明（必填）</label>
            <t-input
              v-model="form.externalChannelLabel"
              placeholder="例如：系统启用前原现金手工账 / 历史外部代付出款"
              :disabled="submitting || !canSubmitForm"
            />
          </div>

          <div class="outbound-loan-backfill-form__field">
            <label class="outbound-loan-backfill-form__label">实际出借日期（必填，不可晚于今日）</label>
            <t-date-picker
              v-model="form.disbursedOn"
              value-type="YYYY-MM-DD"
              :disabled="submitting || !canSubmitForm"
            />
          </div>
        </div>

        <div
          v-if="form.channelMode === 'system' && selectedAccountMeta"
          class="outbound-loan-backfill-form__anchor-bar"
        >
          <span>账户最近余额核对日：<strong class="jg-mono-code">{{ selectedAccountMeta.asOfDate }}</strong></span>
          <span>当前可用登记余额：<strong class="jg-amount">{{ formatLedgerMoney(selectedAccountMeta.balanceYuan) }}</strong></span>
        </div>

        <div class="outbound-loan-backfill-form__field">
          <label class="outbound-loan-backfill-form__label">余额口径（按核对基准日自动防错锁定）</label>
          <t-radio-group
            v-model="form.openingTreatment"
            :disabled="submitting || !canSubmitForm"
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
            class="outbound-loan-backfill-form__hint"
          >
            {{ openingPolicy.postOpeningDisabledReason.value }}
          </p>
          <p
            v-if="
              openingPolicy.includedInOpeningDisabledReason.value &&
                openingPolicy.includedInOpeningDisabledReason.value !== openingPolicy.postOpeningDisabledReason.value
            "
            class="outbound-loan-backfill-form__hint"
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

        <template v-if="form.channelMode === 'system' && form.openingTreatment === 'post_opening_deduct' && selectedAccountMeta">
          <t-alert
            v-if="pendingAllocatedSourceCount > 0"
            theme="info"
            :message="`该账户有 ${pendingAllocatedSourceCount} 个资金来源批次存在在途待核对占用，已自动隐藏以避免冲突。`"
          />
          <FundSourceAutoPoolFieldset
            v-model:manual-mode="manualSourceMode"
            v-model:allocations="backfillAllocationsModel"
            :account-kind="selectedAccountMeta.kind"
            :account-name="selectedAccountMeta.name"
            :available-balance-yuan="selectedAccountMeta.balanceYuan"
            :sources="backfillAutoPoolSources"
            unit="yuan"
            :disabled="submitting"
            :show-auto-fill-button="Boolean(targetAmountUnits && eligibleSources.length > 0)"
            @auto-fill="autoDistributeSources"
          >
            <template #manual-footer>
              <p class="outbound-loan-backfill-form__hint">
                已分摊：<span class="jg-amount">{{ formatLedgerMoney(formatTenThousandthsToDecimal(totalAllocatedUnits)) }}</span>
                <template v-if="allocationRemainingUnits !== null">
                  <template v-if="allocationRemainingUnits < 0n">
                    · 已超额分摊：<strong class="jg-amount jg-money--negative">{{ formatLedgerMoney(formatTenThousandthsToDecimal(-allocationRemainingUnits)) }}</strong>（请调减分摊金额）
                  </template>
                  <template v-else>
                    · 剩余待分摊：<span class="jg-amount">{{ formatLedgerMoney(formatTenThousandthsToDecimal(allocationRemainingUnits)) }}</span>
                  </template>
                </template>
              </p>
              <t-alert
                v-if="allocationRemainingUnits !== null && allocationRemainingUnits < 0n"
                theme="error"
                :message="`当前手工分摊合计已超出出借本金 ${formatLedgerMoney(formatTenThousandthsToDecimal(-allocationRemainingUnits))}，请调减各批次分摊金额至余量为 ¥0.00。`"
              />
            </template>
          </FundSourceAutoPoolFieldset>
        </template>

        <BankFeeOptionalField
          v-model="form.bankFeeYuan"
          :visible="showBankFeeField"
          :disabled="submitting"
        />
      </t-card>

      <t-card
        title="三、借款事由、核对依据、附件与双轨密码确认"
        :bordered="true"
      >
        <div class="outbound-loan-backfill-form__field">
          <label class="outbound-loan-backfill-form__label">借款事由（必填）</label>
          <t-textarea
            v-model="form.reason"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="请写明该笔历史/线下出借的借款事由与用途"
            :disabled="submitting || !canSubmitForm"
          />
        </div>

        <div class="outbound-loan-backfill-form__field">
          <label class="outbound-loan-backfill-form__label">实际出款核对文字依据（必填）</label>
          <t-textarea
            v-model="form.evidenceReference"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="请写明借条编号、银行回单号、现金收据号或历史台账核对记录"
            :disabled="submitting || !canSubmitForm"
          />
        </div>

        <div class="outbound-loan-backfill-form__field">
          <label class="outbound-loan-backfill-form__label">利息约定说明（选填，系统仅核算本金）</label>
          <t-input
            v-model="form.interestNote"
            placeholder="如有约定利息可备注，实收利息另记营业外收入"
            :disabled="submitting || !canSubmitForm"
          />
        </div>

        <div class="outbound-loan-backfill-form__field">
          <label class="outbound-loan-backfill-form__label">借条 / 回单附件（选填，图片或 PDF）</label>
          <JgFileUploader
            v-model="evidenceFiles"
            variant="compact"
            :max="1"
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            :max-bytes="20 * 1024 * 1024"
            :upload="handleEvidenceUpload"
            :disabled="submitting || !canSubmitForm"
            preview-reason="补录对外出借凭证附件在线预览"
            download-reason="补录对外出借凭证附件下载"
            @error="(msg) => { submitError = msg; }"
          />
        </div>

        <div class="outbound-loan-backfill-form__field">
          <label class="outbound-loan-backfill-form__label">备注说明（选填）</label>
          <t-textarea
            v-model="form.note"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可补充历史出借背景说明"
            :disabled="submitting || !canSubmitForm"
          />
        </div>

        <div
          v-if="openingPolicy.requiresPasswordForCreate.value"
          class="outbound-loan-backfill-form__field"
        >
          <label class="outbound-loan-backfill-form__label">
            本人当前登录密码二次确认（一步生效必填，绝不缓存在本地）
          </label>
          <t-input
            v-model="form.confirmationPassword"
            type="password"
            autocomplete="off"
            placeholder="请输入本人当前登录密码以一步确认补录已出借"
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
        amount-label="原出借本金"
        cancel-label="取消返回"
        draft-label="保存草稿"
        :show-draft="(!isResubmit && canSubmitForm) || isEntityDraft"
        :primary-label="primaryActionLabel"
        :busy="submitting || savingEntityDraft"
        :draft-loading="isEntityDraft ? savingEntityDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="uploading || savingEntityDraft || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="uploading || savingEntityDraft || !canSubmitForm || Boolean(openingPolicy.datePolicyError.value)"
        @cancel="router.push(isResubmit && editId ? `/借款总台账/补录已出借/${encodeURIComponent(editId)}` : '/借款总台账')"
        @save-draft="handleActionBarSaveDraft"
        @submit="submit"
      />
    </template>
  </JgActionPageShell>
</template>

<style scoped>
.outbound-loan-backfill-form {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.outbound-loan-backfill-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--jg-space-md);
  margin-top: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}

.outbound-loan-backfill-form__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-sm);
  min-width: 0;
}

.outbound-loan-backfill-form__label {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.outbound-loan-backfill-form__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.outbound-loan-backfill-form__anchor-bar {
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

.outbound-loan-backfill-form__allocations {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
  margin-top: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}

.outbound-loan-backfill-form__allocations-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.outbound-loan-backfill-form__source-list {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.outbound-loan-backfill-form__source-row {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) minmax(160px, 240px);
  gap: var(--jg-space-md);
  align-items: center;
}

.outbound-loan-backfill-form__source-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.outbound-loan-backfill-form__file-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

@media (max-width: 767px) {
  .outbound-loan-backfill-form__source-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
