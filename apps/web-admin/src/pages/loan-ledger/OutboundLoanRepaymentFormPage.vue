<script setup lang="ts">
import {
  chinaDateOnly,
  normalizeBusinessAmount,
  parseOutboundLoanCounterpartyKey,
  tryBuildOutboundLoanCounterpartyKey,
  type OutboundLoanBorrowerKind,
  type OutboundLoanFundingChannel
} from "@jiangkong/shared-domain";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { formatUnknownApiError } from "../../api/error-message";
import {
  cancelOutboundLoanRepayment,
  createOutboundLoanRepayment,
  fetchOutboundLoanBorrowerRepaymentPreview,
  fetchOutboundLoanOptions,
  fetchOutboundLoanRepaymentDetail,
  fetchOutboundLoanRepaymentOptions,
  resubmitOutboundLoanRepayment,
  saveOutboundLoanRepaymentDraft,
  uploadOutboundLoanRepaymentEvidenceFile,
  type CreateOutboundLoanRepaymentInput,
  type OutboundLoanAddOpeningTreatment,
  type OutboundLoanBorrowerPreviewResponse,
  type OutboundLoanFiveState,
  type OutboundLoanPrivateFile,
  type OutboundLoanRepaymentOptionsResponse,
  type ResubmitOutboundLoanRepaymentInput,
  type SaveOutboundLoanRepaymentDraftInput
} from "../../api/outbound-loan.api";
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
  extractDraftAttachmentMeta,
  formatDraftAmountText,
  formatReceiptOpeningTreatmentLabel,
  readDraftBoolean,
  readDraftString
} from "../../lib/form-draft-helpers";
import {
  borrowerKindLabel,
  formatLoanLedgerYuan,
  isPositiveYuan
} from "./loan-ledger.helpers";
import {
  computeRealtimeRepaymentImpact,
  useOutboundLoanRepaymentOpeningPolicy
} from "./components/OutboundLoanRepaymentOpeningPolicy";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const evidencePickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const stagedEvidenceFiles = ref<UploadFile[]>([]);
const evidencePickerScope = `outbound-loan-repayment:${crypto.randomUUID()}`;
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
const editStatus = ref<OutboundLoanFiveState | null>(null);
const isEntityDraft = computed(() => isResubmit.value && editStatus.value === "draft");
const returnReasonBanner = ref("");
const lockedResubmitTreatment = ref<OutboundLoanAddOpeningTreatment | null>(null);
const options = ref<OutboundLoanRepaymentOptionsResponse | null>(null);
const evidenceFile = ref<OutboundLoanPrivateFile | null>(null);
const draftRecheckWarnings = ref<string[]>([]);
const applyingDraftState = ref(false);

const selectedExistingBorrowerKey = ref("");
const previewLoading = ref(false);
const previewError = ref("");
const previewData = ref<OutboundLoanBorrowerPreviewResponse | null>(null);
let previewTimer: ReturnType<typeof setTimeout> | null = null;
let previewSeq = 0;

onBeforeUnmount(() => {
  if (previewTimer) clearTimeout(previewTimer);
  previewSeq += 1;
});

const form = reactive({
  borrowerKind: "" as OutboundLoanBorrowerKind | "",
  borrowerBusinessPartyId: "",
  borrowerUserId: "",
  borrowerName: "",
  projectId: "",
  amountYuan: "",
  receivedOn: chinaDateOnly(),
  channelMode: "system" as "system" | "external",
  scopeKey: "",
  externalChannelLabel: "",
  openingTreatment: "included_in_opening" as OutboundLoanAddOpeningTreatment,
  thirdPartyPayerEnabled: false,
  actualPayerName: "",
  thirdPartyPayerBasis: "",
  evidenceReference: "",
  note: "",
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
    receivedOn: form.receivedOn,
    channelMode: form.channelMode,
    scopeKey: form.scopeKey,
    externalChannelLabel: form.externalChannelLabel,
    openingTreatment: form.openingTreatment,
    thirdPartyPayerEnabled: form.thirdPartyPayerEnabled,
    actualPayerName: form.actualPayerName,
    thirdPartyPayerBasis: form.thirdPartyPayerBasis,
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

const borrowerKindOptions: Array<{ label: string; value: OutboundLoanBorrowerKind }> = [
  { label: "个人 / 在职员工个人借款", value: "person" },
  { label: "外部单位 / 合作方", value: "other" },
  { label: "施工企业", value: "construction_enterprise" }
];

const quickBorrowerOptions = computed(() => {
  const map = new Map<
    string,
    {
      counterpartyKey: string;
      borrowerKind: OutboundLoanBorrowerKind;
      borrowerName: string;
      borrowerBusinessPartyId: string | null;
      borrowerUserId: string | null;
      netRemainingPrincipalYuan: string | null;
    }
  >();

  for (const item of options.value?.borrowerSummaries ?? []) {
    map.set(item.counterpartyKey, {
      counterpartyKey: item.counterpartyKey,
      borrowerKind: item.borrowerKind,
      borrowerName: item.borrowerName,
      borrowerBusinessPartyId: item.borrowerBusinessPartyId,
      borrowerUserId: item.borrowerUserId,
      netRemainingPrincipalYuan: item.netRemainingPrincipalYuan
    });
  }

  for (const suggestion of options.value?.existingBorrowers ?? []) {
    if (!map.has(suggestion.counterpartyKey)) {
      map.set(suggestion.counterpartyKey, {
        counterpartyKey: suggestion.counterpartyKey,
        borrowerKind: suggestion.borrowerKind,
        borrowerName: suggestion.borrowerName,
        borrowerBusinessPartyId: suggestion.borrowerBusinessPartyId,
        borrowerUserId: suggestion.borrowerUserId,
        netRemainingPrincipalYuan: null
      });
    }
  }

  return [...map.values()]
    .sort((a, b) => a.borrowerName.localeCompare(b.borrowerName, "zh"))
    .map((item) => ({
      value: item.counterpartyKey,
      label:
        item.netRemainingPrincipalYuan !== null
          ? `${item.borrowerName}（${borrowerKindLabel(item.borrowerKind)} · 当前净待还 ${formatLoanLedgerYuan(item.netRemainingPrincipalYuan)}）`
          : `${item.borrowerName}（${borrowerKindLabel(item.borrowerKind)}）`,
      meta: item
    }));
});

const constructionEnterpriseOptions = computed(() =>
  (options.value?.constructionEnterprises ?? []).map((item) => ({
    label: item.name,
    value: item.id
  }))
);

const employeeOptions = computed(() =>
  (options.value?.employees ?? []).map((item) => ({
    label: item.phone ? `${item.name}（${item.phone}）` : item.name,
    value: item.id
  }))
);

const projectOptions = computed(() =>
  (options.value?.projects ?? []).map((item) => ({
    label: item.code ? `${item.name}（${item.code}）` : item.name,
    value: item.id
  }))
);

const borrowerNameSuggestions = computed(() => {
  if (form.borrowerKind !== "person" && form.borrowerKind !== "other") return [];
  const names = new Set<string>();
  for (const item of options.value?.borrowerSummaries ?? []) {
    if (item.borrowerKind === form.borrowerKind) names.add(item.borrowerName);
  }
  for (const item of options.value?.existingBorrowers ?? []) {
    if (item.borrowerKind === form.borrowerKind) names.add(item.borrowerName);
  }
  return [...names];
});

const selectableAccounts = computed(() => {
  const all = options.value?.accounts ?? [];
  if (isResubmit.value && lockedResubmitTreatment.value === "post_opening_add") {
    return all.filter((acc) => acc.kind === "company" && acc.canAddPostOpening);
  }
  return all;
});

const accountOptions = computed(() =>
  selectableAccounts.value.map((acc) => ({
    label: `${acc.name}（最近核对 ${acc.asOfDate}）`,
    value: acc.scopeKey
  }))
);

const selectedAccountMeta = computed(
  () => options.value?.accounts.find((item) => item.scopeKey === form.scopeKey) ?? null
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
    !(isResubmit.value && lockedResubmitTreatment.value === "post_opening_add")
);

const receiptChannelRef = computed<OutboundLoanFundingChannel>(() => {
  if (form.channelMode === "external") return "external_channel";
  return selectedAccountMeta.value?.kind ?? "company";
});

const receivedOnRef = computed({
  get: () => form.receivedOn,
  set: (value: string) => {
    form.receivedOn = value;
  }
});

const openingTreatmentRef = computed({
  get: () => form.openingTreatment,
  set: (value: OutboundLoanAddOpeningTreatment) => {
    form.openingTreatment = value;
  }
});

const openingPolicy = useOutboundLoanRepaymentOpeningPolicy({
  receiptChannel: receiptChannelRef,
  account: selectedAccountMeta,
  externalChannelPolicy,
  receivedOn: receivedOnRef,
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

const resolvedPersonName = computed(() => {
  if (form.borrowerKind !== "person") return form.borrowerName.trim();
  if (form.borrowerName.trim()) return form.borrowerName.trim();
  if (form.borrowerUserId) {
    return (
      options.value?.employees.find((emp) => emp.id === form.borrowerUserId)?.name ?? ""
    );
  }
  return "";
});

const currentCounterpartyKey = computed<string | null>(() => {
  if (!form.borrowerKind) return null;
  return tryBuildOutboundLoanCounterpartyKey({
    borrowerKind: form.borrowerKind,
    borrowerBusinessPartyId:
      form.borrowerKind === "construction_enterprise" ? form.borrowerBusinessPartyId : null,
    borrowerName:
      form.borrowerKind === "person"
        ? resolvedPersonName.value
        : form.borrowerKind === "other"
          ? form.borrowerName
          : null
  });
});

const currentBorrowerDisplayName = computed(() => {
  if (form.borrowerKind === "construction_enterprise") {
    return (
      constructionEnterpriseOptions.value.find((item) => item.value === form.borrowerBusinessPartyId)
        ?.label ?? ""
    );
  }
  if (form.borrowerKind === "person") return resolvedPersonName.value;
  return form.borrowerName.trim();
});

const draftEnabled = computed(() => !isResubmit.value);
const formDraft = useServerFormDraft({
  formKey: "outbound_loan_repayment",
  schemaVersion: 1,
  enabled: draftEnabled,
  autoRestoreFromRoute: false,
  isSubmitting: submitting,
  getSnapshot: () => {
    const borrowerLabel = currentBorrowerDisplayName.value;
    const channelLabel =
      form.channelMode === "external"
        ? form.externalChannelLabel.trim() || "外部渠道"
        : (selectedAccountMeta.value?.name ?? "");
    const titleBase = channelLabel ? `${channelLabel} · 收回本金` : "收回本金";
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
        receivedOn: form.receivedOn,
        channelMode: form.channelMode,
        scopeKey: form.scopeKey,
        externalChannelLabel: form.externalChannelLabel,
        openingTreatment: form.openingTreatment,
        thirdPartyPayerEnabled: form.thirdPartyPayerEnabled,
        actualPayerName: form.actualPayerName,
        thirdPartyPayerBasis: form.thirdPartyPayerBasis,
        evidenceReference: form.evidenceReference,
        note: form.note,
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
        "person",
        "other",
        "construction_enterprise"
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
            warnings.push("原草稿所选施工企业已不在当前往来单位列表，请重新选择");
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
      form.receivedOn = readDraftString(data, "receivedOn", chinaDateOnly());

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
            warnings.push("原草稿所选收款资金账户已失效或不在当前可用列表，请重新选择账户");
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
      if (savedTreatment === "included_in_opening" || savedTreatment === "post_opening_add") {
        form.openingTreatment = savedTreatment;
      }

      form.thirdPartyPayerEnabled = readDraftBoolean(data, "thirdPartyPayerEnabled", false);
      form.actualPayerName = readDraftString(data, "actualPayerName");
      form.thirdPartyPayerBasis = readDraftString(data, "thirdPartyPayerBasis");
      form.evidenceReference = readDraftString(data, "evidenceReference");
      form.note = readDraftString(data, "note");
      form.confirmationPassword = "";
      evidenceFile.value = extractDraftAttachmentMeta(draft.attachments, "evidence");

      await nextTick();

      if (form.channelMode === "system") {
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
            `收款账户最近余额核对日已由 ${savedAnchorAsOfDate} 更新为 ${currentAsOfDate}，请复核收款日期与余额口径`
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
    const nextKey = currentCounterpartyKey.value;
    selectedExistingBorrowerKey.value =
      nextKey && quickBorrowerOptions.value.some((item) => item.value === nextKey) ? nextKey : "";
    if (nextKey) {
      scheduleBorrowerPreview();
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
      options.value = await fetchOutboundLoanRepaymentOptions();
    } catch (failure) {
      refreshError = formatUnknownApiError(failure, "刷新最新收款账户与借款人待还选项失败，请重试");
    }
    selectedExistingBorrowerKey.value = "";
    form.borrowerKind = "";
    form.borrowerBusinessPartyId = "";
    form.borrowerUserId = "";
    form.borrowerName = "";
    form.projectId = "";
    form.amountYuan = "";
    form.receivedOn = chinaDateOnly();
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
    form.thirdPartyPayerEnabled = false;
    form.actualPayerName = "";
    form.thirdPartyPayerBasis = "";
    form.evidenceReference = "";
    form.note = "";
    form.confirmationPassword = "";
    form.idempotencyKey = crypto.randomUUID();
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

const optionBorrowerSummary = computed(() => {
  const key = currentCounterpartyKey.value;
  if (!key) return null;
  return options.value?.borrowerSummaries.find((item) => item.counterpartyKey === key) ?? null;
});

const activeRollingSummary = computed(
  () => previewData.value?.ledger.summary ?? optionBorrowerSummary.value ?? null
);

const realtimeImpactPreview = computed(() => {
  const key = currentCounterpartyKey.value;
  const amount = normalizedPositiveAmount.value;
  if (!key || !amount) return null;
  const matchedLedger =
    previewData.value?.counterpartyKey === key ? previewData.value.ledger : null;
  return computeRealtimeRepaymentImpact({
    counterpartyKey: key,
    amountYuan: amount,
    ledger: matchedLedger,
    summaryFallback: matchedLedger ? null : optionBorrowerSummary.value
  });
});

const previewAffectedOrigins = computed(() =>
  (realtimeImpactPreview.value?.allocationsByOrigin ?? []).filter(
    (item) =>
      item.deltaAllocatedYuan !== "0.0000" && item.originId !== "summary-synthetic-origin"
  )
);

function handleBack() {
  if (isResubmit.value && editId.value) {
    void router.push(`/借款总台账/收回本金/${encodeURIComponent(editId.value)}`);
    return;
  }
  void router.push("/借款总台账");
}

function applyQuickBorrowerSelection(rawKey: unknown) {
  const counterpartyKey = typeof rawKey === "string" ? rawKey : "";
  selectedExistingBorrowerKey.value = counterpartyKey;
  if (!counterpartyKey) return;
  const matched = quickBorrowerOptions.value.find((item) => item.value === counterpartyKey)?.meta;
  if (matched) {
    form.borrowerKind = matched.borrowerKind;
    if (matched.borrowerKind === "construction_enterprise") {
      form.borrowerBusinessPartyId = matched.borrowerBusinessPartyId ?? "";
      form.borrowerUserId = "";
      form.borrowerName = "";
    } else if (matched.borrowerKind === "person") {
      form.borrowerBusinessPartyId = "";
      form.borrowerUserId = matched.borrowerUserId ?? "";
      form.borrowerName = matched.borrowerName;
    } else {
      form.borrowerBusinessPartyId = matched.borrowerBusinessPartyId ?? "";
      form.borrowerUserId = "";
      form.borrowerName = matched.borrowerName;
    }
    return;
  }
  applyCounterpartyKeyFallback(counterpartyKey);
}

function applyCounterpartyKeyFallback(rawKey: string) {
  if (!rawKey) return;
  try {
    const parsed = parseOutboundLoanCounterpartyKey(rawKey);
    form.borrowerKind = parsed.borrowerKind;
    if (parsed.borrowerKind === "construction_enterprise") {
      form.borrowerBusinessPartyId = parsed.value;
      form.borrowerUserId = "";
      form.borrowerName = "";
    } else {
      form.borrowerBusinessPartyId = "";
      form.borrowerUserId = "";
      form.borrowerName = parsed.value;
    }
  } catch {
    // ignore invalid query param
  }
}

function onBorrowerKindChange() {
  selectedExistingBorrowerKey.value = "";
  form.borrowerBusinessPartyId = "";
  form.borrowerUserId = "";
  form.borrowerName = "";
}

function onEmployeeChange(rawId: unknown) {
  const employeeId = typeof rawId === "string" ? rawId : "";
  if (!employeeId) return;
  const matched = options.value?.employees.find((emp) => emp.id === employeeId);
  if (matched) {
    form.borrowerName = matched.name;
  }
}

function scheduleBorrowerPreview() {
  if (previewTimer) clearTimeout(previewTimer);
  const key = currentCounterpartyKey.value;
  if (!key) {
    previewSeq += 1;
    previewLoading.value = false;
    previewError.value = "";
    previewData.value = null;
    return;
  }
  const currentSeq = ++previewSeq;
  previewLoading.value = true;
  previewError.value = "";
  previewTimer = setTimeout(async () => {
    try {
      const response = await fetchOutboundLoanBorrowerRepaymentPreview({
        counterpartyKey: key,
        amountYuan: normalizedPositiveAmount.value ?? undefined,
        excludeRepaymentId: editId.value ?? undefined
      });
      if (currentSeq !== previewSeq) return;
      previewData.value = response;
    } catch (failure) {
      if (currentSeq !== previewSeq) return;
      previewError.value = formatUnknownApiError(failure, "借款人滚动抵扣台账读取失败");
    } finally {
      if (currentSeq === previewSeq) previewLoading.value = false;
    }
  }, 180);
}

watch(currentCounterpartyKey, (nextKey) => {
  if (nextKey && quickBorrowerOptions.value.some((item) => item.value === nextKey)) {
    selectedExistingBorrowerKey.value = nextKey;
  } else if (!nextKey) {
    selectedExistingBorrowerKey.value = "";
  }
  if (!loading.value) scheduleBorrowerPreview();
});

watch(
  () => form.thirdPartyPayerEnabled,
  (enabled) => {
    if (applyingDraftState.value) return;
    if (!enabled) {
      form.actualPayerName = "";
      form.thirdPartyPayerBasis = "";
    }
  }
);

async function uploadSystemRepaymentEvidenceWithCapability(
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canCreateBackfill;
  if (!operationAllowed) throw new Error("当前岗位无权上传收回出借本金凭证附件");
  return uploadOutboundLoanRepaymentEvidenceFile(file, idempotencyKey);
}

async function uploadExternalRepaymentEvidenceWithCapability(
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchOutboundLoanRepaymentOptions();
  const operationAllowed = capability.externalChannel.allowed;
  if (!operationAllowed) throw new Error("当前岗位无权上传非系统渠道收回本金凭证附件");
  return uploadOutboundLoanRepaymentEvidenceFile(file, idempotencyKey);
}

async function createSystemRepaymentWithCapability(payload: CreateOutboundLoanRepaymentInput) {
  const capability = await fetchOutboundLoanOptions();
  const operationAllowed = capability.canCreateBackfill;
  if (!operationAllowed) throw new Error("当前岗位无权登记收回出借本金");
  return createOutboundLoanRepayment(payload);
}

async function createExternalRepaymentWithCapability(payload: CreateOutboundLoanRepaymentInput) {
  const capability = await fetchOutboundLoanRepaymentOptions();
  const operationAllowed = capability.externalChannel.allowed;
  if (!operationAllowed) throw new Error("当前岗位无权登记非系统外部历史渠道收回本金");
  return createOutboundLoanRepayment(payload);
}

async function saveRepaymentDraftWithCapability(
  id: string,
  payload: SaveOutboundLoanRepaymentDraftInput
) {
  const capability = await fetchOutboundLoanRepaymentDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许保存草稿");
  return saveOutboundLoanRepaymentDraft(id, payload);
}

async function cancelRepaymentDraftWithCapability(id: string, expectedRevision: number) {
  const capability = await fetchOutboundLoanRepaymentDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许放弃草稿");
  return cancelOutboundLoanRepayment(id, {
    expectedRevision,
    cancelReason: "制单人主动放弃草稿"
  });
}

async function resubmitRepaymentWithCapability(
  id: string,
  payload: ResubmitOutboundLoanRepaymentInput
) {
  const capability = await fetchOutboundLoanRepaymentDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitOutboundLoanRepayment(id, payload);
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
    evidenceFile.value =
      form.channelMode === "external"
        ? await uploadExternalRepaymentEvidenceWithCapability(raw, crypto.randomUUID())
        : await uploadSystemRepaymentEvidenceWithCapability(raw, crypto.randomUUID());
    toastSuccess(`已上传回单附件：${evidenceFile.value.originalName}`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "回单附件上传失败，请重新选择");
  } finally {
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    uploading.value = false;
  }
}

function clearEvidenceFile() {
  evidenceFile.value = null;
}

function buildRepaymentSubmitPayload(): Omit<
  ResubmitOutboundLoanRepaymentInput,
  "expectedRevision"
> | null {
  submitError.value = "";

  if (!form.borrowerKind) {
    submitError.value = "请选择借款人类型或直接从已有借款人中选择";
    return null;
  }
  if (form.borrowerKind === "construction_enterprise" && !form.borrowerBusinessPartyId) {
    submitError.value = "请从外部往来单位资料中选择施工企业借款人";
    return null;
  }
  if (form.borrowerKind === "person" && !form.borrowerUserId && !form.borrowerName.trim()) {
    submitError.value = "请填写个人借款人姓名或选择在职员工";
    return null;
  }
  if (form.borrowerKind === "other" && !form.borrowerName.trim()) {
    submitError.value = "请填写外部合作单位名称";
    return null;
  }

  const normalizedAmount = normalizedPositiveAmount.value;
  if (!normalizedAmount) {
    submitError.value = "请填写大于 0 的收回本金金额（最多保留四位小数）";
    return null;
  }
  if (!form.receivedOn) {
    submitError.value = "请选择实际收款日期";
    return null;
  }
  if (form.channelMode === "system" && !selectedAccountMeta.value) {
    submitError.value = "请选择实际收款的系统资金账户";
    return null;
  }
  if (form.channelMode === "external" && !form.externalChannelLabel.trim()) {
    submitError.value = "请填写非系统外部历史渠道说明";
    return null;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return null;
  }

  if (form.thirdPartyPayerEnabled) {
    if (!form.actualPayerName.trim()) {
      submitError.value = "勾选「由第三方代为归还」时，必须填写实际付款人/单位名称";
      return null;
    }
    if (!form.thirdPartyPayerBasis.trim()) {
      submitError.value = "勾选「由第三方代为归还」时，必须填写代还依据";
      return null;
    }
  }

  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写收款核对文字依据";
    return null;
  }

  const receiptChannel = receiptChannelRef.value;
  const expectedRegistrationId =
    receiptChannel !== "external_channel" && form.openingTreatment === "post_opening_add"
      ? (selectedAccountMeta.value?.currentRegistrationId ?? undefined)
      : undefined;

  const baseBorrowerPayload = {
    borrowerKind: form.borrowerKind,
    borrowerBusinessPartyId:
      form.borrowerKind === "construction_enterprise"
        ? form.borrowerBusinessPartyId
        : undefined,
    borrowerUserId:
      form.borrowerKind === "person" && form.borrowerUserId ? form.borrowerUserId : undefined,
    borrowerName:
      form.borrowerKind === "construction_enterprise"
        ? undefined
        : form.borrowerKind === "person"
          ? resolvedPersonName.value || undefined
          : form.borrowerName.trim() || undefined
  };

  return {
    ...baseBorrowerPayload,
    projectId: form.projectId || undefined,
    amountYuan: normalizedAmount,
    receivedOn: form.receivedOn,
    receiptChannel,
    openingTreatment: form.openingTreatment,
    scopeKey: receiptChannel === "external_channel" ? undefined : form.scopeKey,
    externalChannelLabel:
      receiptChannel === "external_channel" ? form.externalChannelLabel.trim() : undefined,
    expectedRegistrationId,
    thirdPartyPayerEnabled: form.thirdPartyPayerEnabled,
    actualPayerName: form.thirdPartyPayerEnabled ? form.actualPayerName.trim() : undefined,
    thirdPartyPayerBasis: form.thirdPartyPayerEnabled
      ? form.thirdPartyPayerBasis.trim()
      : undefined,
    evidenceReference: form.evidenceReference.trim(),
    evidenceFileId: evidenceFile.value?.id ?? undefined,
    note: form.note.trim() || undefined
  };
}

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!form.borrowerKind) items.push("借款人类型");
  if (form.borrowerKind === "construction_enterprise" && !form.borrowerBusinessPartyId) {
    items.push("施工企业借款人");
  }
  if (form.borrowerKind === "person" && !form.borrowerUserId && !form.borrowerName.trim()) {
    items.push("个人借款人姓名");
  }
  if (form.borrowerKind === "other" && !form.borrowerName.trim()) {
    items.push("外部合作单位名称");
  }
  if (!normalizedPositiveAmount.value) items.push("本次收回本金金额");
  if (!form.receivedOn) items.push("实际收款日期");
  if (form.channelMode === "system" && !form.scopeKey) items.push("实际收款资金账户");
  if (form.channelMode === "external" && !form.externalChannelLabel.trim()) {
    items.push("非系统外部历史渠道说明");
  }
  if (form.thirdPartyPayerEnabled && !form.actualPayerName.trim()) items.push("实际付款人/单位名称");
  if (form.thirdPartyPayerEnabled && !form.thirdPartyPayerBasis.trim()) items.push("代还依据");
  if (!form.evidenceReference.trim()) items.push("核对文字依据");
  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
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
    : openingPolicy.willDirectConfirm.value
      ? "确认收回并立即生效"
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
  const basePayload = buildRepaymentSubmitPayload();
  if (!basePayload) return;
  savingEntityDraft.value = true;
  try {
    const updated = await saveRepaymentDraftWithCapability(editId.value, {
      expectedRevision: editRevision.value,
      ...basePayload
    });
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    initialFormState.value = serializeFormState();
    toastSuccess(`收回本金草稿 ${updated.code} 已保存`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "收回本金草稿保存失败，请核对后重试");
  } finally {
    savingEntityDraft.value = false;
  }
}

async function abandonEntityDraft() {
  if (!isEntityDraft.value || !editId.value) return;
  submitting.value = true;
  submitError.value = "";
  try {
    const updated = await cancelRepaymentDraftWithCapability(editId.value, editRevision.value);
    unsavedGuard.markSubmitted();
    toastSuccess(`已放弃收回本金草稿 ${updated.code}`);
    await router.replace(`/借款总台账/收回本金/${encodeURIComponent(updated.id)}`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "放弃草稿失败，请刷新后重试");
  } finally {
    submitting.value = false;
  }
}

async function submit() {
  const basePayload = buildRepaymentSubmitPayload();
  if (!basePayload) return;

  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    submitError.value = "该笔收回本金登记将一步生效，请输入本人当前登录密码二次确认";
    return;
  }

  submitting.value = true;
  try {
    const channelLabel =
      form.channelMode === "external"
        ? form.externalChannelLabel.trim() || "非系统外部渠道"
        : (selectedAccountMeta.value?.name ?? "");
    if (isResubmit.value && editId.value) {
      const updated = await resubmitRepaymentWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        ...basePayload
      });
      unsavedGuard.markSubmitted();
      toastSuccess(`收回本金单 ${updated.code} 已修改并重新提交财务主管复核`);
      submittedResult.value = {
        code: updated.code,
        statusLabel: "待财务复核",
        statusTone: "primary",
        title: "收回本金单已重新提交复核",
        subtitle: "已提交财务主管复核，审核确认后将按借出先后顺序自动抵扣待还本金。",
        amountText: formatLoanLedgerYuan(basePayload.amountYuan),
        scopeLabel: channelLabel,
        borrowerName: currentBorrowerDisplayName.value,
        approvalRoute: ["修改重提", "财务主管复核确认"],
        smsTimingHint: "本单据已进入待财务主管复核队列，财务主管可在借款总台账办理复核；可点击下方「查看单据详情」查阅。",
        detailPath: `/借款总台账/收回本金/${encodeURIComponent(updated.id)}`
      };
      return;
    }

    const passwordToSubmit = openingPolicy.requiresPasswordForCreate.value
      ? form.confirmationPassword
      : undefined;
    form.confirmationPassword = "";

    const createPayload: CreateOutboundLoanRepaymentInput = {
      idempotencyKey: form.idempotencyKey,
      ...basePayload,
      confirmationPassword: passwordToSubmit
    };
    const created =
      basePayload.receiptChannel === "external_channel"
        ? await createExternalRepaymentWithCapability(createPayload)
        : await createSystemRepaymentWithCapability(createPayload);

    await formDraft.consumeDraft();
    unsavedGuard.markSubmitted();
    const confirmed = created.status === "confirmed";
    toastSuccess(
      confirmed
        ? `收回本金单 ${created.code} 已一步生效，借款人滚动待还本金已同步更新`
        : `收回本金单 ${created.code} 已提交财务主管复核`
    );
    submittedResult.value = {
      code: created.code,
      statusLabel: confirmed ? "已生效" : "待财务复核",
      statusTone: confirmed ? "success" : "primary",
      title: confirmed ? "收回出借本金已立即生效" : "收回出借本金已提交复核",
      subtitle: confirmed
        ? "借款人滚动待还本金与资金台账已同步更新；如需核对凭证或冲销请前往详情页。"
        : "已提交财务主管复核，审核确认后将按借出先后顺序自动冲抵待还本金。",
      amountText: formatLoanLedgerYuan(basePayload.amountYuan),
      scopeLabel: channelLabel,
      borrowerName: currentBorrowerDisplayName.value,
      approvalRoute: confirmed ? [] : ["制单提交", "财务主管复核确认"],
      smsTimingHint: confirmed
        ? "本单据已直接生效入账，无需等待审批短信通知；可点击下方「查看单据详情」查阅归档回单。"
        : "本单据已进入待财务主管复核队列，财务主管可在借款总台账办理复核；可点击下方「查看单据详情」跟进进度。",
      detailPath: `/借款总台账/收回本金/${encodeURIComponent(created.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "收回本金提交失败，请核对内容后重试");
  } finally {
    submitting.value = false;
  }
}

async function initPage() {
  loading.value = true;
  loadError.value = "";
  try {
    options.value = await fetchOutboundLoanRepaymentOptions();
    if (editId.value) {
      const detail = await fetchOutboundLoanRepaymentDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      editStatus.value = detail.status;
      returnReasonBanner.value = detail.returnReason ?? "";
      lockedResubmitTreatment.value = detail.openingTreatment;
      form.borrowerKind = detail.borrowerKind;
      form.borrowerBusinessPartyId = detail.borrowerBusinessPartyId ?? "";
      form.borrowerUserId = detail.borrowerUserId ?? "";
      form.borrowerName =
        detail.borrowerKind === "construction_enterprise" ? "" : detail.borrowerNameSnapshot;
      form.projectId = detail.projectId ?? "";
      form.amountYuan = detail.amountYuan;
      form.receivedOn = detail.receivedOn;
      form.openingTreatment = detail.openingTreatment;
      if (detail.receiptChannel === "external_channel") {
        form.channelMode = "external";
        form.scopeKey = "";
        form.externalChannelLabel = detail.externalChannelLabel ?? "";
      } else {
        form.channelMode = "system";
        form.scopeKey = detail.scopeKey ?? "";
        form.externalChannelLabel = "";
      }
      form.thirdPartyPayerEnabled = detail.thirdPartyPayerEnabled;
      form.actualPayerName = detail.actualPayerName ?? "";
      form.thirdPartyPayerBasis = detail.thirdPartyPayerBasis ?? "";
      form.evidenceReference = detail.evidenceReference;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
      if (quickBorrowerOptions.value.some((item) => item.value === detail.counterpartyKey)) {
        selectedExistingBorrowerKey.value = detail.counterpartyKey;
      }
    } else {
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        const queryKey = readSingleRouteQuery(route.query, "counterpartyKey");
        if (queryKey) {
          applyQuickBorrowerSelection(queryKey);
        }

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
    loadError.value = formatUnknownApiError(failure, "收回本金表单选项读取失败，请刷新重试");
  } finally {
    loading.value = false;
    if (currentCounterpartyKey.value) scheduleBorrowerPreview();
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
    :title="isEntityDraft ? '编辑收回本金草稿' : isResubmit ? '修改并重新提交收回本金' : '登记收回出借本金'"
    subtitle="按同一借款人跨项目借出时间从早到晚自动滚动抵扣；超收部分自动挂为待核对差额并优先抵扣后续补录或新出借。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? submittedResult.statusLabel : ''"
    :status-tone="submittedResult ? submittedResult.statusTone : 'default'"
    back-label="返回借款总台账"
    :busy="submitting || savingEntityDraft"
    :sticky-footer="!submittedResult && !loading && !loadError"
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
      amount-label="收回本金金额"
      business-type-label="收回出借本金"
      :scope-label="submittedResult.scopeLabel"
      payer-label="借款人"
      :payer-name="submittedResult.borrowerName"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续登记"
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
      v-if="isEntityDraft"
      theme="info"
      title="当前正在编辑已撤回的收回本金草稿"
      message="您可随时点击「保存草稿」暂存修改，或直接点击「保存并重新提交财务主管复核」重新送审，也可放弃本草稿。"
    />

    <t-alert
      v-if="isResubmit && returnReasonBanner"
      theme="warning"
      :title="`财务主管退回原因：${returnReasonBanner}`"
      :message="
        lockedResubmitTreatment === 'post_opening_add'
          ? '本退回单原口径为「核对后实收（增加当前余额）」，重提时须保持核对日及之后日期；若口径有误，请返回详情页先「放弃退回单」再另起新单。'
          : '本退回单原口径为「已含当前核对余额 / 历史外部收回（不动系统余额）」，重提时不可改为加余额；若实为核对日后实收，请返回详情页先「放弃退回单」再另起新单。'
      "
    />

    <div
      v-if="!loading && !loadError"
      class="repayment-form"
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
        title="草稿恢复后已按最新账户核对日与借款人信息复检，请确认后再提交"
        :message="draftRecheckWarnings.join('；')"
      />
      <t-card
        title="一、选择借款人与收回本金金额"
        :bordered="true"
      >
        <div class="repayment-form__field">
          <label>快速选择已有借款人（下拉联想，自动回填身份并预览待还）</label>
          <t-select
            :model-value="selectedExistingBorrowerKey"
            :options="quickBorrowerOptions"
            filterable
            clearable
            placeholder="搜索已有借款人姓名 / 单位（推荐从此处选择防止同名拆账）"
            :disabled="submitting"
            @change="applyQuickBorrowerSelection"
          />
        </div>

        <div class="repayment-form__grid">
          <div class="repayment-form__field">
            <label>借款人类型（必填）</label>
            <t-select
              v-model="form.borrowerKind"
              :options="borrowerKindOptions"
              placeholder="请选择借款人类型"
              :disabled="submitting"
              @change="onBorrowerKindChange"
            />
          </div>

          <div
            v-if="form.borrowerKind === 'construction_enterprise'"
            class="repayment-form__field"
          >
            <label>施工企业借款人（必填）</label>
            <t-select
              v-model="form.borrowerBusinessPartyId"
              :options="constructionEnterpriseOptions"
              filterable
              placeholder="从外部往来单位资料库选择施工企业"
              :disabled="submitting"
            />
          </div>

          <div
            v-if="form.borrowerKind === 'person'"
            class="repayment-form__field"
          >
            <label>个人借款人姓名（必填，支持已有借款人联想）</label>
            <t-auto-complete
              v-model="form.borrowerName"
              :options="borrowerNameSuggestions"
              filterable
              highlight-keyword
              clearable
              placeholder="输入或选择个人/包工头/在职员工姓名"
              :disabled="submitting"
            />
          </div>

          <div
            v-if="form.borrowerKind === 'person'"
            class="repayment-form__field"
          >
            <label>关联在职员工账号（选填，若为在职员工个人借款可绑定）</label>
            <t-select
              v-model="form.borrowerUserId"
              :options="employeeOptions"
              filterable
              clearable
              placeholder="非在职员工可留空"
              :disabled="submitting"
              @change="onEmployeeChange"
            />
          </div>

          <div
            v-if="form.borrowerKind === 'other'"
            class="repayment-form__field"
          >
            <label>外部合作单位名称（必填，支持已有借款人联想）</label>
            <t-auto-complete
              v-model="form.borrowerName"
              :options="borrowerNameSuggestions"
              filterable
              highlight-keyword
              clearable
              placeholder="输入或选择外部合作单位全称"
              :disabled="submitting"
            />
          </div>

          <div class="repayment-form__field">
            <label>本次收回本金金额（元，必填，不含实收利息）</label>
            <JgMoneyInput
              v-model="form.amountYuan"
              unit="yuan"
              :max-decimals="4"
              required
              placeholder="例如 50000.00"
              :disabled="submitting"
              aria-label="本次收回本金金额（元）"
            />
          </div>

          <div class="repayment-form__field">
            <label>归属项目（选填，供核对后实收新建资金来源批次归属）</label>
            <t-select
              v-model="form.projectId"
              :options="projectOptions"
              filterable
              clearable
              placeholder="不选则按公司统筹/项目待核对入账"
              :disabled="submitting"
            />
          </div>
        </div>

        <div
          v-if="currentCounterpartyKey"
          class="repayment-form__preview"
        >
          <div class="repayment-form__preview-header">
            <div class="repayment-form__preview-title">
              <strong>借款人滚动本金与先后顺序抵扣实时预览：{{ currentBorrowerDisplayName || currentCounterpartyKey }}</strong>
              <JgStatusTag
                v-if="previewData && previewData.overdueSummary.overdueOriginCount > 0"
                :label="`已逾期 ${previewData.overdueSummary.overdueOriginCount} 笔（最长 ${previewData.overdueSummary.maxOverdueDays} 天 · ${formatLoanLedgerYuan(previewData.overdueSummary.overdueAmountYuan)}）`"
                tone="danger"
                :dot="false"
              />
            </div>
            <span
              v-if="previewLoading"
              class="repayment-form__hint"
            >正在同步逐笔出借明细…</span>
          </div>

          <t-alert
            v-if="previewError"
            theme="warning"
            :message="previewError"
          />

          <template v-if="activeRollingSummary">
            <BusinessStatusSummary
              :items="[
                { label: '当前借出总额', value: formatLoanLedgerYuan(activeRollingSummary.totalPrincipalYuan) },
                { label: '已收回本金', value: formatLoanLedgerYuan(activeRollingSummary.totalConfirmedRepaymentYuan) },
                { label: '合同实付抵扣', value: formatLoanLedgerYuan(activeRollingSummary.totalConfirmedContractOffsetYuan) },
                { label: '双向显式互抵', value: formatLoanLedgerYuan(activeRollingSummary.totalConfirmedBilateralOffsetYuan) },
                { label: '坏账核销', value: formatLoanLedgerYuan(activeRollingSummary.totalConfirmedWriteOffYuan) },
                { label: '当前净待还', value: formatLoanLedgerYuan(activeRollingSummary.netRemainingPrincipalYuan), tone: isPositiveYuan(activeRollingSummary.netRemainingPrincipalYuan) ? 'primary' : 'success' }
              ]"
              appearance="metrics"
            />

            <p
              v-if="isPositiveYuan(activeRollingSummary.excessReceivedYuan)"
              class="repayment-form__hint"
            >
              该借款人当前已有超收/待核对差额 {{ formatLoanLedgerYuan(activeRollingSummary.excessReceivedYuan) }}。
            </p>
            <p
              v-if="activeRollingSummary.pendingReductionCount > 0"
              class="repayment-form__hint"
            >
              另有 {{ activeRollingSummary.pendingReductionCount }} 笔待财务主管复核的减债单据（合计 {{ formatLoanLedgerYuan(activeRollingSummary.pendingReductionYuan) }}），复核生效前暂不计入已抵扣本金。
            </p>
          </template>

          <div
            v-if="realtimeImpactPreview"
            class="repayment-form__impact"
          >
            <div class="repayment-form__impact-metrics">
              <span>本次预计核销待还本金：<strong class="jg-money">{{ formatLoanLedgerYuan(realtimeImpactPreview.newlyAllocatedYuan) }}</strong></span>
              <span>本次新增超收差额：<strong class="jg-money">{{ formatLoanLedgerYuan(realtimeImpactPreview.newlyExcessYuan) }}</strong></span>
              <span>生效后净待还本金：<strong class="jg-money">{{ formatLoanLedgerYuan(realtimeImpactPreview.after.netRemainingPrincipalYuan) }}</strong></span>
              <span>生效后累计超收差额：<strong class="jg-money">{{ formatLoanLedgerYuan(realtimeImpactPreview.after.excessReceivedYuan) }}</strong></span>
            </div>

            <t-alert
              v-if="isPositiveYuan(realtimeImpactPreview.newlyExcessYuan)"
              theme="warning"
              :message="`本次收回金额超出当前已录可抵扣借出本金 ${formatLoanLedgerYuan(realtimeImpactPreview.newlyExcessYuan)}，系统不卡单：超出部分将挂为该借款人的「超收 / 待核对差额」，后续补录更早的历史借出或发生新出借时将自动优先抵扣。`"
            />

            <div
              v-if="previewAffectedOrigins.length > 0"
              class="repayment-form__origin-preview"
            >
              <div class="repayment-form__origin-title">
                预计按借出时间从早到晚自动冲抵以下出借记录：
              </div>
              <ul class="repayment-form__origin-list">
                <li
                  v-for="item in previewAffectedOrigins"
                  :key="`${item.originKind}:${item.originId}`"
                >
                  <span class="jg-mono-code">{{ item.occurredOn }}</span>
                  <span>{{ item.projectName || '公司层面出借' }}</span>
                  <span
                    v-if="item.code"
                    class="jg-mono-code"
                  >{{ item.code }}</span>
                  <span>预计抵扣 <strong class="jg-money">{{ formatLoanLedgerYuan(item.deltaAllocatedYuan) }}</strong></span>
                  <span class="repayment-form__hint">（抵扣后该笔剩余 {{ formatLoanLedgerYuan(item.afterRemainingYuan) }}）</span>
                </li>
              </ul>
            </div>
            <p
              v-else-if="activeRollingSummary && activeRollingSummary.originCount === 0"
              class="repayment-form__hint"
            >
              该借款人当前尚未录入已生效的对外出借记录，本次收回生效后将全额挂为「超收 / 待核对差额」，待后续补录出借后自动抵扣。
            </p>
          </div>
        </div>
      </t-card>

      <t-card
        title="二、收款渠道、收款日期与核对日余额口径"
        :bordered="true"
      >
        <div class="repayment-form__field">
          <label>实际收款渠道（必填）</label>
          <t-radio-group
            v-model="form.channelMode"
            :disabled="submitting"
          >
            <t-radio
              value="system"
              :disabled="selectableAccounts.length === 0"
            >
              系统资金账户（启用中公司对公户 / 公共现金）
            </t-radio>
            <t-radio
              value="external"
              :disabled="!canSelectExternalChannel"
            >
              非系统外部历史渠道（锁死不动系统账户余额）
            </t-radio>
          </t-radio-group>
        </div>

        <div class="repayment-form__grid">
          <div
            v-if="form.channelMode === 'system'"
            class="repayment-form__field"
          >
            <label>实际收款资金账户（必填）</label>
            <t-select
              v-model="form.scopeKey"
              :options="accountOptions"
              placeholder="选择启用中的公司对公户或公共现金"
              :disabled="submitting"
            />
          </div>

          <div
            v-else
            class="repayment-form__field"
          >
            <label>非系统外部历史渠道说明（必填）</label>
            <t-input
              v-model="form.externalChannelLabel"
              placeholder="例如：系统启用前原现金手工账收回 / 历史老板个人卡代收"
              :disabled="submitting"
            />
          </div>

          <div class="repayment-form__field">
            <label>实际收款日期（必填，不可晚于今日）</label>
            <t-date-picker
              v-model="form.receivedOn"
              value-type="YYYY-MM-DD"
              :disabled="submitting"
            />
          </div>
        </div>

        <div
          v-if="form.channelMode === 'system' && selectedAccountMeta"
          class="repayment-form__anchor-bar"
        >
          <span>账户最近余额核对日：<strong class="jg-mono-code">{{ selectedAccountMeta.asOfDate }}</strong></span>
          <span>当前已登记余额：<strong class="jg-money">{{ selectedAccountMeta.balanceYuan !== null ? formatLoanLedgerYuan(selectedAccountMeta.balanceYuan) : '待核对（未知）' }}</strong></span>
        </div>

        <div class="repayment-form__field">
          <label>核对日余额口径（按账户最近核对日系统自动核对锁定）</label>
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
            class="repayment-form__hint"
          >
            {{ openingPolicy.postOpeningDisabledReason.value }}
          </p>
          <p
            v-if="
              openingPolicy.includedInOpeningDisabledReason.value &&
                openingPolicy.includedInOpeningDisabledReason.value !== openingPolicy.postOpeningDisabledReason.value
            "
            class="repayment-form__hint"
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
        title="三、第三方代还、核对依据与确认提交"
        :bordered="true"
      >
        <div class="repayment-form__field">
          <div class="repayment-form__switch-row">
            <t-checkbox
              v-model="form.thirdPartyPayerEnabled"
              :disabled="submitting"
            >
              由第三方代为归还（资金由第三方打入，账务仍精确冲抵原借款人本金）
            </t-checkbox>
          </div>
          <p
            v-if="!form.thirdPartyPayerEnabled"
            class="repayment-form__hint"
          >
            默认实际付款方为借款人本人/本单位（{{ currentBorrowerDisplayName || '请先选择借款人' }}）。
          </p>
        </div>

        <template v-if="form.thirdPartyPayerEnabled">
          <t-alert
            theme="info"
            :message="`资金由第三方实际打入，本单据仍严格归集并冲抵原借款人「${currentBorrowerDisplayName || '待选择'}」的借出本金；详情页与资金明细账均会明示实际付款人。`"
          />
          <div class="repayment-form__grid">
            <div class="repayment-form__field">
              <label>实际付款人/单位名称（必填）</label>
              <t-input
                v-model="form.actualPayerName"
                placeholder="填写银行回单/收据上的实际打款人姓名或单位全称"
                :disabled="submitting"
              />
            </div>
            <div class="repayment-form__field">
              <label>代还依据（必填）</label>
              <t-input
                v-model="form.thirdPartyPayerBasis"
                placeholder="例如：借款人微信/书面委托某单位或亲属代还本金"
                :disabled="submitting"
              />
            </div>
          </div>
        </template>

        <div class="repayment-form__field">
          <label>核对文字依据（必填）</label>
          <t-textarea
            v-model="form.evidenceReference"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="请写明银行回单流水号、现金收据号、对账记录或借款人还款确认说明"
            :disabled="submitting"
          />
        </div>

        <div class="repayment-form__field">
          <label>回单附件（选填，支持图片或 PDF，私有加密存储）</label>
          <DurableFilePicker
            ref="evidencePickerRef"
            :model-value="stagedEvidenceFiles"
            :owner="auth.user?.id || 'outbound-loan-repayment'"
            :scope="evidencePickerScope"
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            :limit-bytes="20 * 1024 * 1024"
            :disabled="uploading || submitting"
            :run-mutation="runAttachmentMutation"
            @update:model-value="onEvidenceFilesChange"
          />
          <div
            v-if="evidenceFile"
            class="repayment-form__upload-row"
          >
            <span class="repayment-form__file-name">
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

        <div class="repayment-form__field">
          <label>备注说明（选填）</label>
          <t-textarea
            v-model="form.note"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可补充本次收回背景（若含实收利息请另走营业外收入登记，切勿混入本金）"
            :disabled="submitting"
          />
        </div>

        <div
          v-if="openingPolicy.requiresPasswordForCreate.value"
          class="repayment-form__field"
        >
          <label>本人登录密码二次确认（一步生效必填，绝不保存本地）</label>
          <t-input
            v-model="form.confirmationPassword"
            type="password"
            autocomplete="off"
            placeholder="请输入本人当前登录密码以一步确认收回本金"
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
        amount-label="收回本金"
        cancel-label="取消返回"
        draft-label="保存草稿"
        :show-draft="!isResubmit || isEntityDraft"
        :primary-label="primaryActionLabel"
        :busy="submitting || savingEntityDraft"
        :draft-loading="isEntityDraft ? savingEntityDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="uploading || savingEntityDraft || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="uploading || savingEntityDraft || Boolean(openingPolicy.datePolicyError.value)"
        @cancel="handleBack"
        @save-draft="handleActionBarSaveDraft"
        @submit="submit"
      />
    </template>
  </JgActionPageShell>
</template>

<style scoped>
.repayment-form {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.repayment-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}

.repayment-form__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-sm);
}

.repayment-form__field label {
  font-size: var(--jg-font-size-body);
  font-weight: 500;
  color: var(--jg-color-text-secondary);
}

.repayment-form__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.repayment-form__preview {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}

.repayment-form__preview-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.repayment-form__preview-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.repayment-form__impact {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.repayment-form__impact-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.repayment-form__origin-preview {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.repayment-form__origin-title {
  font-size: var(--jg-font-size-meta);
  font-weight: 500;
  color: var(--jg-color-text-secondary);
}

.repayment-form__origin-list {
  margin: 0;
  padding-left: var(--jg-space-lg);
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.repayment-form__origin-list li {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  align-items: baseline;
}

.repayment-form__anchor-bar {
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

.repayment-form__switch-row {
  display: flex;
  align-items: center;
}

.repayment-form__upload-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
}

.repayment-form__file-name {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}
</style>
