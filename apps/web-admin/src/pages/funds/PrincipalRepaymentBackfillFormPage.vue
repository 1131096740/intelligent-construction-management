<script setup lang="ts">
import {
  chinaDateOnly,
  normalizeBusinessAmount,
  parseContributorKey,
  sumBusinessAmounts,
  tryBuildContributorKey
} from "@jiangkong/shared-domain";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { formatUnknownApiError } from "../../api/error-message";
import { fetchFundAccount } from "../../api/fund-account.api";
import {
  createPrincipalRepaymentBackfill,
  fetchPrincipalRepaymentBackfillDetail,
  fetchPrincipalRepaymentBackfillOptions,
  fetchPrincipalRepaymentContributorPreview,
  resubmitPrincipalRepaymentBackfill,
  updatePrincipalRepaymentBackfillDraft,
  uploadPrincipalRepaymentBackfillEvidence,
  type PrincipalRepaymentBackfillOptions,
  type PrincipalRepaymentBackfillStatus,
  type PrincipalRepaymentContributorKind,
  type PrincipalRepaymentContributorPreviewResponse,
  type PrincipalRepaymentEvidenceFile,
  type PrincipalRepaymentOpeningTreatment,
  type PrincipalRepaymentPaymentChannel
} from "../../api/principal-repayment-backfill.api";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import { useAuthStore } from "../../auth/auth.store";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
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
  formatLedgerMoney,
  formatTenThousandthsToDecimal,
  parseYuanToTenThousandths
} from "./fund-account-ledger.helpers";
import {
  extractDraftAttachmentMeta,
  formatBackfillOpeningTreatmentLabel,
  formatDraftAmountText,
  readDraftBoolean,
  readDraftString
} from "./fund-form-draft.helpers";
import {
  usePrincipalRepaymentOpeningTreatment,
  type PrincipalRepaymentOpeningAccountContext
} from "./useFundAccountOpeningTreatment";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const evidencePickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const stagedEvidenceFiles = ref<UploadFile[]>([]);
const evidencePickerScope = `principal-repayment-backfill:${crypto.randomUUID()}`;
const runAttachmentMutation = async (task: () => Promise<void>) => {
  await task();
};

const editId = computed(() => (typeof route.params.id === "string" ? route.params.id : null));
const isResubmit = computed(() => Boolean(editId.value));
const editStatus = ref<PrincipalRepaymentBackfillStatus | null>(null);
const isDraftEdit = computed(() => Boolean(editId.value) && editStatus.value === "draft");
const loading = ref(true);
const submitting = ref(false);
const savingEntityDraft = ref(false);
const uploading = ref(false);
const loadError = ref("");
const submitError = ref("");

const editRevision = ref(1);
const editCode = ref("");
const returnReasonBanner = ref("");
const lockedResubmitTreatment = ref<PrincipalRepaymentOpeningTreatment | null>(null);
const options = ref<PrincipalRepaymentBackfillOptions | null>(null);
const evidenceFile = ref<PrincipalRepaymentEvidenceFile | null>(null);
const allocationInputs = reactive<Record<string, string>>({});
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
  contributorName: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);

const previewLoading = ref(false);
const previewError = ref("");
const previewData = ref<PrincipalRepaymentContributorPreviewResponse | null>(null);
let previewTimer: ReturnType<typeof setTimeout> | null = null;
let previewSeq = 0;

onBeforeUnmount(() => {
  if (previewTimer) clearTimeout(previewTimer);
  previewSeq += 1;
});

const form = reactive({
  contributorKind: "" as PrincipalRepaymentContributorKind | "",
  contributorId: "",
  contributorName: "",
  amountYuan: "",
  paidOn: chinaDateOnly(),
  channelMode: "system" as "system" | "external",
  scopeKey: "",
  externalChannelLabel: "",
  openingTreatment: "included_in_opening" as PrincipalRepaymentOpeningTreatment,
  thirdPartyPayeeEnabled: false,
  actualPayeeName: "",
  thirdPartyPayeeBasis: "",
  evidenceReference: "",
  note: "",
  confirmationPassword: "",
  idempotencyKey: crypto.randomUUID()
});

const initialFormState = ref("");
function serializeFormState(): string {
  return JSON.stringify({
    contributorKind: form.contributorKind,
    contributorId: form.contributorId,
    contributorName: form.contributorName,
    amountYuan: form.amountYuan,
    paidOn: form.paidOn,
    channelMode: form.channelMode,
    scopeKey: form.scopeKey,
    externalChannelLabel: form.externalChannelLabel,
    openingTreatment: form.openingTreatment,
    thirdPartyPayeeEnabled: form.thirdPartyPayeeEnabled,
    actualPayeeName: form.actualPayeeName,
    thirdPartyPayeeBasis: form.thirdPartyPayeeBasis,
    evidenceReference: form.evidenceReference,
    note: form.note,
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

const contributorKindOptions: Array<{ label: string; value: PrincipalRepaymentContributorKind }> = [
  { label: "我方公司", value: "company" },
  { label: "施工企业", value: "construction_enterprise" },
  { label: "个人", value: "person" },
  { label: "其他出资方", value: "other" }
];

const contributorEntityOptions = computed(() => {
  const list =
    form.contributorKind === "company"
      ? (options.value?.companies ?? [])
      : (options.value?.constructionEnterprises ?? []);
  return list.map((item) => ({ label: item.name, value: item.id }));
});

const contributorNameSuggestions = computed(() => {
  if (form.contributorKind !== "person" && form.contributorKind !== "other") return [];
  return (options.value?.existingContributors ?? [])
    .filter((item) => item.contributorKind === form.contributorKind)
    .map((item) => item.contributorName);
});

const selectedAccountMeta = computed(
  () => options.value?.accounts.find((item) => item.scopeKey === form.scopeKey) ?? null
);

const selectableAccounts = computed(() => {
  const all = options.value?.accounts ?? [];
  if (isResubmit.value && lockedResubmitTreatment.value === "post_opening_deduct") {
    return all.filter((acc) => acc.kind === "company" && acc.canDeductPostOpening);
  }
  return all;
});

const accountOptions = computed(() =>
  selectableAccounts.value.map((acc) => ({
    label: `${acc.name}（最近核对 ${acc.asOfDate}）`,
    value: acc.scopeKey
  }))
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

const paymentChannelRef = computed<PrincipalRepaymentPaymentChannel>(() => {
  if (form.channelMode === "external") return "external_channel";
  return selectedAccountMeta.value?.kind ?? "company";
});

const selectedAccountContext = computed<PrincipalRepaymentOpeningAccountContext | null>(() => {
  if (form.channelMode === "external") return null;
  const acc = selectedAccountMeta.value;
  if (!acc) return null;
  return {
    asOfDate: acc.asOfDate,
    balanceYuan: acc.balanceYuan,
    hasPendingCorrection: acc.hasPendingCorrection,
    hasAmbiguousHold: acc.hasAmbiguousHold,
    allowedOpeningTreatments: acc.allowedOpeningTreatments,
    canDeductPostOpening: acc.canDeductPostOpening,
    canRecordHistorical: acc.canRecordHistorical,
    directConfirmForPostOpening: acc.directConfirmForPostOpening,
    directConfirmForHistorical: acc.directConfirmForHistorical,
    requiresPasswordForPostOpening: acc.requiresPasswordForPostOpening,
    requiresPasswordForHistorical: acc.requiresPasswordForHistorical
  };
});

const paidOnRef = computed({
  get: () => form.paidOn,
  set: (value: string) => {
    form.paidOn = value;
  }
});

const openingTreatmentRef = computed({
  get: () => form.openingTreatment,
  set: (value: PrincipalRepaymentOpeningTreatment) => {
    form.openingTreatment = value;
  }
});

const openingPolicy = usePrincipalRepaymentOpeningTreatment({
  paymentChannel: paymentChannelRef,
  account: selectedAccountContext,
  externalChannelPolicy,
  paidOn: paidOnRef,
  openingTreatment: openingTreatmentRef,
  isResubmit,
  lockedResubmitTreatment
});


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

const currentContributorKey = computed<string | null>(() => {
  if (!form.contributorKind) return null;
  return tryBuildContributorKey({
    contributorKind: form.contributorKind,
    contributorId:
      form.contributorKind === "company" || form.contributorKind === "construction_enterprise"
        ? form.contributorId
        : null,
    contributorName:
      form.contributorKind === "person" || form.contributorKind === "other"
        ? form.contributorName
        : null
  });
});

const currentContributorDisplayName = computed(() => {
  if (form.contributorKind === "company" || form.contributorKind === "construction_enterprise") {
    return (
      contributorEntityOptions.value.find((item) => item.value === form.contributorId)?.label ?? ""
    );
  }
  return form.contributorName.trim();
});

const draftEnabled = computed(() => !isResubmit.value);
const formDraft = useServerFormDraft({
  formKey: "principal_repayment_backfill",
  schemaVersion: 1,
  enabled: draftEnabled,
  autoRestoreFromRoute: false,
  isSubmitting: submitting,
  getSnapshot: () => {
    const contributorLabel = currentContributorDisplayName.value;
    const channelLabel =
      form.channelMode === "external"
        ? form.externalChannelLabel.trim() || "外部渠道"
        : (selectedAccountMeta.value?.name ?? "");
    const titleBase = channelLabel ? `${channelLabel} · 已归还本金补录` : "已归还本金补录";
    const serializedAllocations: Record<string, string> = {};
    for (const [batchId, raw] of Object.entries(allocationInputs)) {
      if (typeof raw === "string" && raw.trim()) {
        serializedAllocations[batchId] = raw;
      }
    }
    return {
      title: contributorLabel ? `${titleBase}（${contributorLabel}）` : titleBase,
      amountText: formatDraftAmountText(form.amountYuan),
      scopeKey: form.channelMode === "system" ? (form.scopeKey || null) : null,
      payload: {
        contributorKind: form.contributorKind,
        contributorId: form.contributorId,
        contributorName: form.contributorName,
        amountYuan: form.amountYuan,
        paidOn: form.paidOn,
        channelMode: form.channelMode,
        scopeKey: form.scopeKey,
        externalChannelLabel: form.externalChannelLabel,
        openingTreatment: form.openingTreatment,
        thirdPartyPayeeEnabled: form.thirdPartyPayeeEnabled,
        actualPayeeName: form.actualPayeeName,
        thirdPartyPayeeBasis: form.thirdPartyPayeeBasis,
        evidenceReference: form.evidenceReference,
        note: form.note,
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
      const rawKind = readDraftString(data, "contributorKind");
      const validKinds: PrincipalRepaymentContributorKind[] = [
        "company",
        "construction_enterprise",
        "person",
        "other"
      ];
      form.contributorKind = validKinds.includes(rawKind as PrincipalRepaymentContributorKind)
        ? (rawKind as PrincipalRepaymentContributorKind)
        : "";
      form.contributorName = readDraftString(data, "contributorName");
      const savedContributorId = readDraftString(data, "contributorId");
      if (form.contributorKind === "company" || form.contributorKind === "construction_enterprise") {
        const list =
          form.contributorKind === "company"
            ? (options.value?.companies ?? [])
            : (options.value?.constructionEnterprises ?? []);
        if (savedContributorId && list.some((item) => item.id === savedContributorId)) {
          form.contributorId = savedContributorId;
        } else if (savedContributorId) {
          form.contributorId = "";
          warnings.push("原草稿所选原出资单位已不在当前企业库列表，请重新选择");
        } else {
          form.contributorId = "";
        }
      } else {
        form.contributorId = "";
      }

      form.amountYuan = readDraftString(data, "amountYuan");
      form.paidOn = readDraftString(data, "paidOn", chinaDateOnly());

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
            warnings.push("原草稿所选付款资金账户已失效或不在当前可用列表，请重新选择账户");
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

      form.thirdPartyPayeeEnabled = readDraftBoolean(data, "thirdPartyPayeeEnabled", false);
      form.actualPayeeName = readDraftString(data, "actualPayeeName");
      form.thirdPartyPayeeBasis = readDraftString(data, "thirdPartyPayeeBasis");
      form.evidenceReference = readDraftString(data, "evidenceReference");
      form.note = readDraftString(data, "note");
      form.confirmationPassword = "";
      evidenceFile.value = extractDraftAttachmentMeta(draft.attachments, "evidence");

      for (const key of Object.keys(allocationInputs)) delete allocationInputs[key];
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
            `付款账户最近余额核对日已由 ${savedAnchorAsOfDate} 更新为 ${currentAsOfDate}，请复核付款日期与余额口径`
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
    if (currentContributorKey.value) {
      scheduleContributorPreview();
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
      options.value = await fetchPrincipalRepaymentBackfillOptions();
    } catch (failure) {
      refreshError = formatUnknownApiError(failure, "刷新最新账户与来源批次选项失败，请重试");
    }
    form.contributorKind = "";
    form.contributorId = "";
    form.contributorName = "";
    form.amountYuan = "";
    form.paidOn = chinaDateOnly();
    form.channelMode = selectableAccounts.value.length > 0 ? "system" : (externalChannelPolicy.value.allowed ? "external" : "system");
    form.scopeKey = selectableAccounts.value.length === 1 ? selectableAccounts.value[0]!.scopeKey : "";
    form.externalChannelLabel = "";
    form.openingTreatment = "included_in_opening";
    form.thirdPartyPayeeEnabled = false;
    form.actualPayeeName = "";
    form.thirdPartyPayeeBasis = "";
    form.evidenceReference = "";
    form.note = "";
    form.confirmationPassword = "";
    form.idempotencyKey = crypto.randomUUID();
    for (const key of Object.keys(allocationInputs)) delete allocationInputs[key];
    evidenceFile.value = null;
    stagedEvidenceFiles.value = [];
    previewData.value = null;
    previewError.value = "";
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

const totalAllocatedUnits = computed(() => {
  let total = 0n;
  for (const source of eligibleSources.value) {
    const units = parseYuanToTenThousandths(allocationInputs[source.id] ?? "");
    if (units !== null && units > 0n) total += units;
  }
  return total;
});

const targetAmountUnits = computed(() => parseYuanToTenThousandths(normalizedPositiveAmount.value ?? ""));

const allocationRemainingUnits = computed(() => {
  if (targetAmountUnits.value === null) return null;
  return targetAmountUnits.value - totalAllocatedUnits.value;
});

const previewNewlyExcessUnits = computed(() => {
  const raw = previewData.value?.preview?.newlyExcessYuan;
  return raw ? (parseYuanToTenThousandths(raw) ?? 0n) : 0n;
});

const previewAffectedOrigins = computed(() =>
  (previewData.value?.preview?.allocationsByOrigin ?? []).filter(
    (item) => item.deltaAllocatedYuan !== "0.0000"
  )
);

function sourceProjectTag(source: { projectStatus: string; sourceName: string | null }): string {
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

function onContributorKindChange() {
  form.contributorId = "";
  form.contributorName = "";
}

function scheduleContributorPreview() {
  if (previewTimer) clearTimeout(previewTimer);
  const key = currentContributorKey.value;
  if (!key) {
    previewSeq += 1;
    previewLoading.value = false;
    previewError.value = "";
    previewData.value = null;
    return;
  }
  const amount = normalizedPositiveAmount.value ?? undefined;
  const paidOn = /^\d{4}-\d{2}-\d{2}$/u.test(form.paidOn) ? form.paidOn : undefined;
  const currentSeq = ++previewSeq;
  previewLoading.value = true;
  previewError.value = "";
  previewTimer = setTimeout(async () => {
    try {
      const response = await fetchPrincipalRepaymentContributorPreview({
        contributorKey: key,
        amountYuan: amount,
        paidOn,
        excludeBackfillId: editId.value ?? undefined
      });
      if (currentSeq !== previewSeq) return;
      previewData.value = response;
    } catch (failure) {
      if (currentSeq !== previewSeq) return;
      previewError.value = formatUnknownApiError(failure, "出资方滚动抵扣预览读取失败");
    } finally {
      if (currentSeq === previewSeq) previewLoading.value = false;
    }
  }, 220);
}

watch(
  [currentContributorKey, normalizedPositiveAmount, () => form.paidOn],
  () => {
    if (!loading.value) scheduleContributorPreview();
  }
);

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

watch(
  () => form.thirdPartyPayeeEnabled,
  (enabled) => {
    if (applyingDraftState.value) return;
    if (!enabled) {
      form.actualPayeeName = "";
      form.thirdPartyPayeeBasis = "";
    }
  }
);

async function uploadSystemPrincipalBackfillEvidenceWithCapability(
  scopeKey: string,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchFundAccount(scopeKey);
  const operationAllowed = capability.canRegisterAdvance;
  if (!operationAllowed) throw new Error("当前岗位无权上传已归还本金凭证");
  return uploadPrincipalRepaymentBackfillEvidence(file, idempotencyKey);
}

async function uploadExternalPrincipalBackfillEvidenceWithCapability(
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchPrincipalRepaymentBackfillOptions();
  const operationAllowed = capability.externalChannel.allowed;
  if (!operationAllowed) throw new Error("当前岗位无权上传非系统外部渠道已归还本金凭证");
  return uploadPrincipalRepaymentBackfillEvidence(file, idempotencyKey);
}

async function createSystemPrincipalBackfillWithCapability(
  scopeKey: string,
  payload: Parameters<typeof createPrincipalRepaymentBackfill>[0]
) {
  const capability = await fetchFundAccount(scopeKey);
  const operationAllowed = capability.canRegisterAdvance;
  if (!operationAllowed) throw new Error("当前岗位无权通过所选系统账户登记已归还本金补录");
  return createPrincipalRepaymentBackfill(payload);
}

async function createExternalPrincipalBackfillWithCapability(
  payload: Parameters<typeof createPrincipalRepaymentBackfill>[0]
) {
  const capability = await fetchPrincipalRepaymentBackfillOptions();
  const operationAllowed = capability.externalChannel.allowed;
  if (!operationAllowed) throw new Error("当前岗位无权登记非系统外部渠道已归还本金补录");
  return createPrincipalRepaymentBackfill(payload);
}

async function resubmitPrincipalBackfillWithCapability(
  id: string,
  payload: Parameters<typeof resubmitPrincipalRepaymentBackfill>[1]
) {
  const capability = await fetchPrincipalRepaymentBackfillDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitPrincipalRepaymentBackfill(id, payload);
}

async function updatePrincipalBackfillDraftWithCapability(
  id: string,
  payload: Parameters<typeof updatePrincipalRepaymentBackfillDraft>[1]
) {
  const capability = await fetchPrincipalRepaymentBackfillDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许保存草稿");
  return updatePrincipalRepaymentBackfillDraft(id, payload);
}

async function onEvidenceFilesChange(files: UploadFile[]) {
  stagedEvidenceFiles.value = files;
  const latest = files[files.length - 1];
  const raw = latest?.raw as (File & { uploadRequestKey?: string }) | undefined;
  if (!(raw instanceof File)) return;
  const requestKey = raw.uploadRequestKey;
  if (form.channelMode === "system" && !form.scopeKey) {
    submitError.value = "请先选择付款资金账户或切换为外部付款渠道后再上传凭证附件";
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    return;
  }
  uploading.value = true;
  submitError.value = "";
  try {
    evidenceFile.value =
      form.channelMode === "external"
        ? await uploadExternalPrincipalBackfillEvidenceWithCapability(raw, crypto.randomUUID())
        : await uploadSystemPrincipalBackfillEvidenceWithCapability(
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
    throw new Error("核对后扣减余额时，各资金来源批次分摊合计必须严格等于本次归还金额");
  }
  return lines;
}

function buildValidatedFormCommon(requireCreatePassword: boolean) {
  submitError.value = "";

  if (!form.contributorKind) {
    submitError.value = "请选择原出资方类型";
    return null;
  }
  if (
    (form.contributorKind === "company" || form.contributorKind === "construction_enterprise") &&
    !form.contributorId
  ) {
    submitError.value = "请从资料列表中选择原出资单位";
    return null;
  }
  if ((form.contributorKind === "person" || form.contributorKind === "other") && !form.contributorName.trim()) {
    submitError.value = "请填写原出资方姓名或名称";
    return null;
  }
  const normalizedAmount = normalizedPositiveAmount.value;
  if (!normalizedAmount) {
    submitError.value = "请填写大于 0 的实际归还金额（最多保留四位小数）";
    return null;
  }
  if (!form.paidOn) {
    submitError.value = "请选择实际付款日期";
    return null;
  }
  if (form.channelMode === "system" && !selectedAccountMeta.value) {
    submitError.value = "请选择实际付款的系统资金账户";
    return null;
  }
  if (form.channelMode === "external" && !form.externalChannelLabel.trim()) {
    submitError.value = "请填写非系统登记渠道（历史外部付款）说明";
    return null;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return null;
  }

  let sourceAllocations: Array<{ sourceBatchId: string; amountYuan: string }> | undefined;
  if (form.channelMode === "system" && form.openingTreatment === "post_opening_deduct") {
    try {
      sourceAllocations = buildValidatedSourceAllocations(normalizedAmount);
    } catch (failure) {
      submitError.value = formatUnknownApiError(failure, "请核对资金来源批次分摊");
      return null;
    }
  }

  if (form.thirdPartyPayeeEnabled) {
    if (!form.actualPayeeName.trim()) {
      submitError.value = "勾选原出资方指定第三方代收时，必须填写实际收款方名称";
      return null;
    }
    if (!form.thirdPartyPayeeBasis.trim()) {
      submitError.value = "勾选原出资方指定第三方代收时，必须填写第三方代收依据";
      return null;
    }
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写实际付款核对依据";
    return null;
  }
  if (requireCreatePassword && openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    submitError.value = "该笔已归还本金补录将一步生效，请输入本人当前密码二次确认";
    return null;
  }

  const paymentChannel = paymentChannelRef.value;
  const isEntityKind =
    form.contributorKind === "company" || form.contributorKind === "construction_enterprise";
  const expectedRegistrationId =
    paymentChannel !== "external_channel" && form.openingTreatment === "post_opening_deduct"
      ? (selectedAccountMeta.value?.currentRegistrationId ?? null)
      : null;

  return {
    paymentChannel,
    commonPayload: {
      contributorKind: form.contributorKind,
      contributorId: isEntityKind ? form.contributorId : null,
      contributorName: isEntityKind ? null : form.contributorName.trim(),
      amountYuan: normalizedAmount,
      paidOn: form.paidOn,
      paymentChannel,
      openingTreatment: form.openingTreatment,
      scopeKey: paymentChannel === "external_channel" ? null : form.scopeKey,
      expectedRegistrationId,
      externalChannelLabel:
        paymentChannel === "external_channel" ? form.externalChannelLabel.trim() : null,
      sourceAllocations,
      thirdPartyPayeeEnabled: form.thirdPartyPayeeEnabled,
      actualPayeeName: form.thirdPartyPayeeEnabled ? form.actualPayeeName.trim() : null,
      thirdPartyPayeeBasis: form.thirdPartyPayeeEnabled
        ? form.thirdPartyPayeeBasis.trim()
        : null,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null
    }
  };
}

async function saveEntityDraft() {
  if (!isDraftEdit.value || !editId.value) return;
  const validated = buildValidatedFormCommon(false);
  if (!validated) return;
  savingEntityDraft.value = true;
  try {
    const updated = await updatePrincipalBackfillDraftWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      ...validated.commonPayload
    });
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    initialFormState.value = serializeFormState();
    broadcastWorkItemsMutated(
      auth.user?.id,
      `/principal-repayment-backfills/${updated.id}/draft`
    );
    toastSuccess(`草稿 ${updated.code} 已保存`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "保存草稿失败，请核对后重试");
  } finally {
    savingEntityDraft.value = false;
  }
}

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!form.contributorKind) items.push("原出资方类型");
  if ((form.contributorKind === "company" || form.contributorKind === "construction_enterprise") && !form.contributorId) {
    items.push("原出资单位");
  }
  if ((form.contributorKind === "person" || form.contributorKind === "other") && !form.contributorName.trim()) {
    items.push("原出资方姓名或名称");
  }
  if (!normalizedPositiveAmount.value) items.push("本次实际归还本金金额");
  if (!form.paidOn) items.push("实际付款日期");
  if (form.channelMode === "system" && !form.scopeKey) items.push("实际付款资金账户");
  if (form.channelMode === "external" && !form.externalChannelLabel.trim()) items.push("非系统外部付款渠道说明");
  if (form.thirdPartyPayeeEnabled && !form.actualPayeeName.trim()) items.push("实际收款方名称");
  if (form.thirdPartyPayeeEnabled && !form.thirdPartyPayeeBasis.trim()) items.push("第三方代收依据");
  if (!form.evidenceReference.trim()) items.push("实际付款核对依据");
  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    items.push("本人当前登录密码二次确认");
  }
  return items;
});

const actionBarAmountText = computed(() =>
  form.amountYuan.trim() ? formatLedgerMoney(form.amountYuan.trim()) : undefined
);

const primaryActionLabel = computed(() =>
  isDraftEdit.value
    ? "重新提交"
    : isResubmit.value
      ? "保存并重新提交财务主管复核"
      : openingPolicy.willDirectConfirm.value
        ? "确认补录并立即生效"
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

async function submit() {
  const validated = buildValidatedFormCommon(!isResubmit.value);
  if (!validated) return;

  submitting.value = true;
  try {
    const channelLabel =
      form.channelMode === "external"
        ? form.externalChannelLabel.trim() || "非系统外部渠道"
        : (selectedAccountMeta.value?.name ?? "");

    if (isResubmit.value && editId.value) {
      const updated = await resubmitPrincipalBackfillWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        ...validated.commonPayload
      });
      unsavedGuard.markSubmitted();
      broadcastWorkItemsMutated(
        auth.user?.id,
        `/principal-repayment-backfills/${updated.id}/resubmit`
      );
      toastSuccess(`补录单 ${updated.code} 已修改并重新提交财务主管复核`);
      submittedResult.value = {
        code: updated.code,
        statusLabel: "待财务复核",
        statusTone: "primary",
        title: "已归还本金补录已重新提交复核",
        subtitle: "已提交财务主管复核，审核确认后按借入先后顺序自动滚动抵扣出资方待还本金。",
        amountText: formatLedgerMoney(validated.commonPayload.amountYuan),
        scopeLabel: channelLabel,
        contributorName: currentContributorDisplayName.value,
        approvalRoute: ["修改重提", "财务主管复核确认"],
        smsTimingHint: "本单据已进入待财务主管复核队列，财务主管可在待归还本金台账办理复核；可点击下方「查看单据详情」查阅。",
        detailPath: `/资金账户/已归还本金补录/${encodeURIComponent(updated.id)}`
      };
      return;
    }

    const passwordToSubmit = openingPolicy.requiresPasswordForCreate.value
      ? form.confirmationPassword
      : undefined;
    form.confirmationPassword = "";

    const createPayload = {
      idempotencyKey: form.idempotencyKey,
      ...validated.commonPayload,
      confirmationPassword: passwordToSubmit
    };
    const created =
      validated.paymentChannel === "external_channel"
        ? await createExternalPrincipalBackfillWithCapability(createPayload)
        : await createSystemPrincipalBackfillWithCapability(form.scopeKey, createPayload);

    await formDraft.consumeDraft();
    unsavedGuard.markSubmitted();
    const confirmed = created.status === "confirmed";
    toastSuccess(
      confirmed
        ? `已归还本金补录 ${created.code} 已直接生效，出资方滚动待还本金已同步更新`
        : `已归还本金补录 ${created.code} 已提交财务主管复核`
    );
    submittedResult.value = {
      code: created.code,
      statusLabel: confirmed ? "已生效" : "待财务复核",
      statusTone: confirmed ? "success" : "primary",
      title: confirmed ? "已归还本金补录已直接生效" : "已归还本金补录已提交复核",
      subtitle: confirmed
        ? "已按借入时间从早到晚自动滚动冲抵，出资方待还本金台账已同步更新。"
        : "已提交财务主管复核，审核确认后正式冲抵出资方待还本金；您可在详情页跟进进度。",
      amountText: formatLedgerMoney(validated.commonPayload.amountYuan),
      scopeLabel: channelLabel,
      contributorName: currentContributorDisplayName.value,
      approvalRoute: confirmed ? [] : ["制单提交", "财务主管复核确认"],
      smsTimingHint: confirmed
        ? "本单据已直接生效入账，无需等待审批短信通知；可点击下方「查看单据详情」查阅归档凭证。"
        : "本单据已进入待财务主管复核队列，财务主管可在待归还本金台账办理复核；可点击下方「查看单据详情」跟进进度。",
      detailPath: `/资金账户/已归还本金补录/${encodeURIComponent(created.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "已归还本金补录提交失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}

function applyQueryContributorKey(rawKey: string) {
  if (!rawKey) return;
  try {
    const parsed = parseContributorKey(rawKey);
    form.contributorKind = parsed.contributorKind;
    if (parsed.contributorKind === "company" || parsed.contributorKind === "construction_enterprise") {
      form.contributorId = parsed.value;
      form.contributorName = "";
    } else {
      form.contributorId = "";
      form.contributorName = parsed.value;
    }
  } catch {
    // ignore invalid query param
  }
}

async function initPage() {
  loading.value = true;
  loadError.value = "";
  try {
    options.value = await fetchPrincipalRepaymentBackfillOptions();
    if (editId.value) {
      const detail = await fetchPrincipalRepaymentBackfillDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      editStatus.value = detail.status;
      returnReasonBanner.value = detail.returnReason ?? "";
      lockedResubmitTreatment.value = detail.openingTreatment;
      form.contributorKind = detail.contributorKind;
      form.contributorId = detail.contributorId ?? "";
      form.contributorName =
        detail.contributorKind === "person" || detail.contributorKind === "other"
          ? detail.contributorNameSnapshot
          : "";
      form.amountYuan = detail.amountYuan;
      form.paidOn = detail.paidOn;
      form.openingTreatment = detail.openingTreatment;
      if (detail.paymentChannel === "external_channel") {
        form.channelMode = "external";
        form.scopeKey = "";
        form.externalChannelLabel = detail.externalChannelLabel ?? "";
      } else {
        form.channelMode = "system";
        form.scopeKey = detail.scopeKey ?? "";
        form.externalChannelLabel = "";
      }
      form.thirdPartyPayeeEnabled = detail.thirdPartyPayeeEnabled;
      form.actualPayeeName = detail.actualPayeeName ?? "";
      form.thirdPartyPayeeBasis = detail.thirdPartyPayeeBasis ?? "";
      form.evidenceReference = detail.evidenceReference;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
      for (const alloc of detail.sourceAllocations) {
        if (eligibleSources.value.some((s) => s.id === alloc.sourceBatchId)) {
          allocationInputs[alloc.sourceBatchId] = alloc.amountYuan;
        }
      }
    } else {
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        const queryContributorKey = readSingleRouteQuery(route.query, "contributorKey");
        if (queryContributorKey) applyQueryContributorKey(queryContributorKey);

        const accounts = options.value.accounts ?? [];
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
    initialFormState.value = serializeFormState();
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "已归还本金补录选项读取失败，请刷新重试");
  } finally {
    loading.value = false;
    if (currentContributorKey.value) scheduleContributorPreview();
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
    :title="isDraftEdit ? '编辑已归还本金补录草稿' : isResubmit ? '修改并重新提交已归还本金补录' : '补录已归还本金'"
    subtitle="支持一笔实付合并冲抵同一出资方的多笔跨项目借入（按借入时间从早到晚自动滚动抵扣）；超还部分自动挂为待核对差额并优先抵扣后续或补录借入。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? submittedResult.statusLabel : ''"
    :status-tone="submittedResult ? submittedResult.statusTone : 'default'"
    back-to="/资金账户?tab=principal-returns"
    back-label="返回待归还本金"
    :busy="submitting || savingEntityDraft"
    :sticky-footer="!submittedResult && !loading && !loadError"
  >
    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-text="submittedResult.amountText"
      amount-label="本次归还本金"
      business-type-label="已归还本金补录"
      :scope-label="submittedResult.scopeLabel"
      payee-label="被冲抵原出资方"
      :payee-name="submittedResult.contributorName"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续补录"
      :show-create-another="!isResubmit"
      secondary-action-label="返回待归还本金"
      secondary-action-to="/资金账户?tab=principal-returns"
      @create-another="handleCreateAnother"
    />

    <template v-else>
    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    />
    <t-alert
      v-if="isResubmit && returnReasonBanner"
      theme="warning"
      :title="`财务主管退回原因：${returnReasonBanner}`"
      :message="
        lockedResubmitTreatment === 'post_opening_deduct'
          ? '本退回单原口径为「核对后实付（扣减当前余额）」，重提时须保持核对日及之后日期并重新核对资金来源批次；若口径有误，请返回详情页先「作废放弃」再另起新单。'
          : '本退回单原口径为「已含当前核对余额 / 外部付款（不动系统余额）」，重提时不可改为扣余额；若实为核对日后扣余额实付，请返回详情页先「作废放弃」再另起新单。'
      "
    />

    <div
      v-if="!loading && !loadError"
      class="principal-backfill-form"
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
        title="草稿恢复后已按最新账户核对日与出资方信息复检，请确认后再提交"
        :message="draftRecheckWarnings.join('；')"
      />
      <t-card
        title="一、被冲抵的原出资方与归还金额"
        :bordered="true"
      >
        <div class="principal-backfill-form__grid">
          <div class="principal-backfill-form__field">
            <label>原出资方类型（必填）</label>
            <t-select
              v-model="form.contributorKind"
              :options="contributorKindOptions"
              placeholder="请选择原出资方类型"
              :disabled="submitting"
              @change="onContributorKindChange"
            />
          </div>

          <div
            v-if="form.contributorKind === 'company' || form.contributorKind === 'construction_enterprise'"
            class="principal-backfill-form__field"
          >
            <label>原出资单位（必填）</label>
            <t-select
              v-model="form.contributorId"
              :options="contributorEntityOptions"
              filterable
              placeholder="从企业资料库选择原出资单位"
              :disabled="submitting"
            />
          </div>

          <div
            v-if="form.contributorKind === 'person' || form.contributorKind === 'other'"
            class="principal-backfill-form__field"
          >
            <label>原出资方姓名或名称（必填，支持已有出资方联想防写重）</label>
            <t-auto-complete
              v-model="form.contributorName"
              :options="contributorNameSuggestions"
              filterable
              highlight-keyword
              clearable
              placeholder="优先从已有出资方选择，或直接输入新增名称"
              :disabled="submitting"
            />
          </div>

          <div class="principal-backfill-form__field">
            <label>本次实际归还本金金额（元，必填）</label>
            <JgMoneyInput
              v-model="form.amountYuan"
              unit="yuan"
              :max-decimals="4"
              required
              placeholder="例如 50000.00"
              :disabled="submitting"
            />
          </div>
        </div>

        <div
          v-if="currentContributorKey"
          class="principal-backfill-form__preview"
        >
          <div class="principal-backfill-form__preview-header">
            <strong>出资方滚动往来本金实时预览：{{ currentContributorDisplayName || currentContributorKey }}</strong>
            <span
              v-if="previewLoading"
              class="principal-backfill-form__hint"
            >正在计算滚动抵扣…</span>
          </div>

          <t-alert
            v-if="previewError"
            theme="warning"
            :message="previewError"
          />

          <template v-else-if="previewData">
            <BusinessStatusSummary
              :items="[
                { label: '当前累计借入', value: formatLedgerMoney(previewData.ledger.summary.totalPrincipalYuan) },
                { label: '正式申请已还', value: formatLedgerMoney(previewData.ledger.summary.totalFormalPaidYuan) },
                { label: '已生效补录已还', value: formatLedgerMoney(previewData.ledger.summary.totalBackfillRepaidYuan) },
                { label: '当前超还差额', value: formatLedgerMoney(previewData.ledger.summary.excessRepaidYuan) },
                { label: '当前净待还本金', value: formatLedgerMoney(previewData.ledger.summary.netRemainingPrincipalYuan) }
              ]"
              appearance="metrics"
            />

            <p
              v-if="previewData.ledger.summary.pendingBackfillCount > 0"
              class="principal-backfill-form__hint"
            >
              另有 {{ previewData.ledger.summary.pendingBackfillCount }} 笔待财务主管复核的补录单（合计 {{ formatLedgerMoney(previewData.ledger.summary.pendingBackfillYuan) }}），复核生效前暂不计入已抵扣本金。
            </p>

            <div
              v-if="previewData.preview"
              class="principal-backfill-form__impact"
            >
              <div class="principal-backfill-form__impact-metrics">
                <span>本次预计直接抵扣待还本金：<strong class="jg-money">{{ formatLedgerMoney(previewData.preview.newlyAllocatedYuan) }}</strong></span>
                <span>本次新增超还差额：<strong class="jg-money">{{ formatLedgerMoney(previewData.preview.newlyExcessYuan) }}</strong></span>
                <span>生效后净待还本金：<strong class="jg-money">{{ formatLedgerMoney(previewData.preview.after.netRemainingPrincipalYuan) }}</strong></span>
                <span>生效后累计超还差额：<strong class="jg-money">{{ formatLedgerMoney(previewData.preview.after.excessRepaidYuan) }}</strong></span>
              </div>

              <t-alert
                v-if="previewNewlyExcessUnits > 0n"
                theme="warning"
                :message="`本次归还金额超出当前已录可抵扣借入本金 ${formatLedgerMoney(previewData.preview.newlyExcessYuan)}，系统不卡单：超出部分将挂为该出资方的「超还 / 待核对差额」，后续补录更早的历史借入或发生新借入时将自动按时间从早到晚抵扣。`"
              />

              <div
                v-if="previewAffectedOrigins.length"
                class="principal-backfill-form__origin-preview"
              >
                <div class="principal-backfill-form__origin-title">
                  预计按借入时间从早到晚自动冲抵以下借入记录：
                </div>
                <ul class="principal-backfill-form__origin-list">
                  <li
                    v-for="item in previewAffectedOrigins"
                    :key="`${item.sourceKind}:${item.sourceId}`"
                  >
                    <span class="jg-mono-code">{{ item.occurredOn }}</span>
                    <span>{{ item.projectName || '公司日常' }}</span>
                    <span
                      v-if="item.code"
                      class="jg-mono-code"
                    >{{ item.code }}</span>
                    <span>本次抵扣 <strong class="jg-money">{{ formatLedgerMoney(item.deltaAllocatedYuan) }}</strong></span>
                    <span class="principal-backfill-form__hint">（冲抵后该笔剩余 {{ formatLedgerMoney(item.afterRemainingYuan) }}）</span>
                  </li>
                </ul>
              </div>
              <p
                v-else-if="previewData.ledger.summary.originCount === 0"
                class="principal-backfill-form__hint"
              >
                该出资方当前尚未录入借入记录，本次归还生效后将全额挂为「超还 / 待核对差额」，待后续补录借入后自动冲抵。
              </p>
            </div>
          </template>
        </div>
      </t-card>

      <t-card
        title="二、付款渠道、付款日期与余额口径"
        :bordered="true"
      >
        <div class="principal-backfill-form__field">
          <label>实际付款渠道（必填）</label>
          <t-radio-group
            v-model="form.channelMode"
            :disabled="submitting"
          >
            <t-radio
              value="system"
              :disabled="selectableAccounts.length === 0"
            >
              系统资金账户（公共现金 / 启用中公司对公户）
            </t-radio>
            <t-radio
              value="external"
              :disabled="!canSelectExternalChannel"
            >
              非系统登记渠道 / 历史外部付款（永不动系统账户余额）
            </t-radio>
          </t-radio-group>
        </div>

        <div class="principal-backfill-form__grid">
          <div
            v-if="form.channelMode === 'system'"
            class="principal-backfill-form__field"
          >
            <label>实际付款资金账户（必填）</label>
            <t-select
              v-model="form.scopeKey"
              :options="accountOptions"
              placeholder="选择公共现金或启用中的我方公司对公户"
              :disabled="submitting"
            />
          </div>

          <div
            v-else
            class="principal-backfill-form__field"
          >
            <label>非系统外部付款渠道说明（必填）</label>
            <t-input
              v-model="form.externalChannelLabel"
              placeholder="例如：原老板个人卡历史代还 / 接管前原现金手工账"
              :disabled="submitting"
            />
          </div>

          <div class="principal-backfill-form__field">
            <label>实际付款日期（必填，不可晚于今日）</label>
            <t-date-picker
              v-model="form.paidOn"
              value-type="YYYY-MM-DD"
              :disabled="submitting"
            />
          </div>
        </div>

        <div
          v-if="form.channelMode === 'system' && selectedAccountMeta"
          class="principal-backfill-form__anchor-bar"
        >
          <span>账户最近余额核对日：<strong class="jg-mono-code">{{ selectedAccountMeta.asOfDate }}</strong></span>
          <span>当前可用登记余额：<strong class="jg-money">{{ formatLedgerMoney(selectedAccountMeta.balanceYuan) }}</strong></span>
        </div>

        <div class="principal-backfill-form__field">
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
            class="principal-backfill-form__hint"
          >
            {{ openingPolicy.postOpeningDisabledReason.value }}
          </p>
          <p
            v-if="
              openingPolicy.includedInOpeningDisabledReason.value &&
                openingPolicy.includedInOpeningDisabledReason.value !== openingPolicy.postOpeningDisabledReason.value
            "
            class="principal-backfill-form__hint"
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

        <div
          v-if="form.channelMode === 'system' && form.openingTreatment === 'post_opening_deduct' && selectedAccountMeta"
          class="principal-backfill-form__allocations"
        >
          <div class="principal-backfill-form__allocations-head">
            <div>
              <strong>资金来源批次扣减分摊（必填，合计须严格等于归还金额）</strong>
              <p class="principal-backfill-form__hint">
                已分摊：<span class="jg-money">{{ formatLedgerMoney(formatTenThousandthsToDecimal(totalAllocatedUnits)) }}</span>
                <template v-if="allocationRemainingUnits !== null">
                  · 剩余待分摊：<span class="jg-money">{{ formatLedgerMoney(formatTenThousandthsToDecimal(allocationRemainingUnits < 0n ? 0n : allocationRemainingUnits)) }}</span>
                </template>
              </p>
            </div>
            <t-button
              variant="outline"
              size="small"
              :disabled="submitting || !targetAmountUnits || eligibleSources.length === 0"
              @click="autoDistributeSources"
            >
              按顺序自动分摊
            </t-button>
          </div>

          <t-alert
            v-if="pendingAllocatedSourceCount > 0"
            theme="info"
            :message="`该账户有 ${pendingAllocatedSourceCount} 个资金来源批次存在在途待核对占用，已自动隐藏以避免冲突。`"
          />

          <t-alert
            v-if="eligibleSources.length === 0"
            theme="warning"
            message="所选资金账户当前没有可直接扣减的可用资金来源批次，请核对账户余额或稍后重试。"
          />

          <div
            v-else
            class="principal-backfill-form__source-list"
          >
            <div
              v-for="(source, index) in eligibleSources"
              :key="source.id"
              class="principal-backfill-form__source-row"
            >
              <div class="principal-backfill-form__source-meta">
                <span>来源 {{ index + 1 }}：<strong>{{ source.sourceName || '待核对来源' }}</strong></span>
                <JgStatusTag
                  :label="sourceProjectTag(source)"
                  tone="default"
                  :dot="false"
                />
                <span class="principal-backfill-form__hint">可用 {{ formatLedgerMoney(source.amountYuan) }}</span>
              </div>
              <JgMoneyInput
                :model-value="allocationInputs[source.id] ?? ''"
                unit="yuan"
                :max-decimals="4"
                placeholder="本次扣减金额（元）"
                :disabled="submitting"
                @update:model-value="(val) => (allocationInputs[source.id] = val)"
              />
            </div>
          </div>
        </div>
      </t-card>

      <t-card
        title="三、实际收款方（第三方代收）、核对依据与密码确认"
        :bordered="true"
      >
        <div class="principal-backfill-form__field">
          <div class="principal-backfill-form__switch-row">
            <t-checkbox
              v-model="form.thirdPartyPayeeEnabled"
              :disabled="submitting"
            >
              原出资方指定第三方代收（资金打给第三方，账务仍冲抵原出资方借入本金）
            </t-checkbox>
          </div>
          <p
            v-if="!form.thirdPartyPayeeEnabled"
            class="principal-backfill-form__hint"
          >
            默认实际收款方为原出资方本人/本单位（{{ currentContributorDisplayName || '请先选择原出资方' }}）。
          </p>
        </div>

        <template v-if="form.thirdPartyPayeeEnabled">
          <t-alert
            theme="info"
            :message="`资金实际支付给指定第三方，本单据仍严格归集并冲抵原出资方「${currentContributorDisplayName || '待选择'}」的借入本金；详情页与资金明细账均会明示原出资方与实际收款方。`"
          />
          <div class="principal-backfill-form__grid">
            <div class="principal-backfill-form__field">
              <label>实际收款方名称（必填）</label>
              <t-input
                v-model="form.actualPayeeName"
                placeholder="填写银行回单/收据上的实际收款人姓名或单位全称"
                :disabled="submitting"
              />
            </div>
            <div class="principal-backfill-form__field">
              <label>第三方代收依据（必填）</label>
              <t-input
                v-model="form.thirdPartyPayeeBasis"
                placeholder="例如：原出资方微信/书面委托付款至某某账号"
                :disabled="submitting"
              />
            </div>
          </div>
        </template>

        <div class="principal-backfill-form__field">
          <label>实际付款核对依据（必填）</label>
          <t-textarea
            v-model="form.evidenceReference"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="请写明银行回单号、现金收据号、对账记录或出资方签收凭据说明"
            :disabled="submitting"
          />
        </div>

        <div class="principal-backfill-form__field">
          <label>还款凭证附件（可选，图片或 PDF）</label>
          <DurableFilePicker
            ref="evidencePickerRef"
            :model-value="stagedEvidenceFiles"
            :owner="auth.user?.id || 'principal-repayment-backfill'"
            :scope="evidencePickerScope"
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            :limit-bytes="20 * 1024 * 1024"
            :disabled="uploading || submitting"
            :run-mutation="runAttachmentMutation"
            @update:model-value="onEvidenceFilesChange"
          />
          <div
            v-if="evidenceFile"
            class="principal-backfill-form__upload-row"
          >
            <span class="principal-backfill-form__file-name">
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

        <div class="principal-backfill-form__field">
          <label>备注说明（可选）</label>
          <t-textarea
            v-model="form.note"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可补充历史还款背景或合并归还说明（若含利息请另走费用报销或线下已付补录）"
            :disabled="submitting"
          />
        </div>

        <div
          v-if="openingPolicy.requiresPasswordForCreate.value"
          class="principal-backfill-form__field"
        >
          <label>本人当前登录密码二次确认（一步生效必填，绝不缓存在本地）</label>
          <t-input
            v-model="form.confirmationPassword"
            type="password"
            autocomplete="off"
            placeholder="请输入本人当前登录密码以一步确认已归还本金补录"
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
        amount-label="归还本金"
        cancel-label="取消返回"
        draft-label="保存草稿"
        :show-draft="!isResubmit || isDraftEdit"
        :primary-label="primaryActionLabel"
        :busy="submitting || savingEntityDraft"
        :draft-loading="isDraftEdit ? savingEntityDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="uploading || savingEntityDraft || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="uploading || savingEntityDraft || Boolean(openingPolicy.datePolicyError.value)"
        :data-testid="isDraftEdit ? 'principal-backfill-save-draft-btn' : 'principal-backfill-action-bar'"
        @cancel="router.push('/资金账户?tab=principal-returns')"
        @save-draft="handleActionBarSaveDraft"
        @submit="submit"
      />
    </template>
  </JgActionPageShell>
</template>

<style scoped>
.principal-backfill-form {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.principal-backfill-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}

.principal-backfill-form__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-sm);
}

.principal-backfill-form__field label {
  font-size: var(--jg-font-size-body);
  font-weight: 500;
  color: var(--jg-color-text-secondary);
}

.principal-backfill-form__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.principal-backfill-form__preview {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}

.principal-backfill-form__preview-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.principal-backfill-form__impact {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.principal-backfill-form__impact-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.principal-backfill-form__origin-preview {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.principal-backfill-form__origin-title {
  font-size: var(--jg-font-size-meta);
  font-weight: 500;
  color: var(--jg-color-text-secondary);
}

.principal-backfill-form__origin-list {
  margin: 0;
  padding-left: var(--jg-space-lg);
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.principal-backfill-form__origin-list li {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  align-items: baseline;
}

.principal-backfill-form__anchor-bar {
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

.principal-backfill-form__allocations {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
  margin-top: var(--jg-space-md);
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}

.principal-backfill-form__allocations-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.principal-backfill-form__source-list {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.principal-backfill-form__source-row {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) minmax(160px, 240px);
  gap: var(--jg-space-md);
  align-items: center;
}

@media (max-width: 767px) {
  .principal-backfill-form__source-row {
    grid-template-columns: minmax(0, 1fr);
  }
}

.principal-backfill-form__source-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.principal-backfill-form__switch-row {
  display: flex;
  align-items: center;
}

.principal-backfill-form__upload-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
}

.principal-backfill-form__file-name {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

:deep(.t-date-picker) {
  width: 100%;
}
</style>
