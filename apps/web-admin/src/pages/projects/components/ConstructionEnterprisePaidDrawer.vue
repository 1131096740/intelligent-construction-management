<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useAuthStore } from "../../../auth/auth.store";
import { CoreFlowApiError } from "../../../api/core-flow-http.helpers";
import {
  fetchUpwardRemittanceCompanyContext,
  type UpwardRemittanceCompanyContext
} from "../../../api/fund-account.api";
import type { FundReceiptOpeningTreatment } from "../../../api/fund-account-advance.api";
import {
  confirmConstructionPaymentCorrection,
  fetchConstructionEnterprisePaid,
  fetchConstructionPaymentCorrectionCapability,
  fetchProjectUpstreamFundFacts,
  fetchProjectUpstreamFundReferenceOptions,
  requestConstructionPaymentCorrection,
  type ConfirmConstructionPaymentCorrectionPayload,
  type ProjectConstructionEnterprisePaidEntryReadModel,
  type ProjectConstructionEnterprisePaidSummaryReadModel,
  type ProjectUpstreamFundFactReadModel,
  type ProjectUpstreamFundReferenceOptionsReadModel,
  type RequestConstructionPaymentCorrectionPayload
} from "../../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../../api/error-message";
import JgBusinessHelp from "../../../components/JgBusinessHelp.vue";
import JgSlideDrawer from "../../../components/JgSlideDrawer.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { centsTextToInputYuanText, formatCentsDisplay, yuanTextToCentsText } from "../../../lib/money";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import { formatBeijingDate } from "../../../lib/date-display";

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
  canConfirm: boolean;
}>();
const emit = defineEmits<{
  "update:modelValue": [visible: boolean];
  saved: [];
}>();

const auth = useAuthStore();
const isCompact = useCompactViewport();
const roleSet = computed(() => new Set([
  ...(auth.user?.globalRoleKeys ?? []),
  ...(auth.user?.roleKeys ?? [])
]));
const isAccountantReadonly = computed(
  () =>
    roleSet.value.has("finance_accountant") &&
    !roleSet.value.has("finance_director") &&
    !roleSet.value.has("finance_staff") &&
    !roleSet.value.has("comprehensive_director")
);
const canFetchCompanyContext = computed(
  () =>
    roleSet.value.has("finance_staff") ||
    roleSet.value.has("finance_director") ||
    roleSet.value.has("finance_accountant")
);
const canFetchCorrectionCapability = computed(
  () =>
    !isAccountantReadonly.value &&
    (roleSet.value.has("comprehensive_director") ||
      roleSet.value.has("finance_staff") ||
      roleSet.value.has("finance_director"))
);

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});
const loading = ref(false);
const error = ref("");
const message = ref("");
const items = ref<ProjectConstructionEnterprisePaidEntryReadModel[]>([]);
const summary = ref<ProjectConstructionEnterprisePaidSummaryReadModel | null>(null);
const nextCursor = ref<string | null>(null);
const correctionCapability = ref<string[]>([]);

const correctionVisible = ref(false);
const correctionTarget = ref<ProjectConstructionEnterprisePaidEntryReadModel | null>(null);
const correctionStage = ref<"request" | "confirm">("request");
const correctionSubmitting = ref(false);
const correctionError = ref("");
const idempotencyKey = ref(crypto.randomUUID());

const originalRemittanceFact = ref<ProjectUpstreamFundFactReadModel | null>(null);
const remittanceReferenceOptions = ref<ProjectUpstreamFundReferenceOptionsReadModel | null>(null);
const remittanceCompanyContext = ref<UpwardRemittanceCompanyContext | null>(null);
const crossedCorrection = ref(false);
const crossCorrectionWarning = ref("");
const targetOpeningTreatment = ref<FundReceiptOpeningTreatment | null>(null);
let remittanceContextSeq = 0;

const correctionForm = reactive({
  amountYuan: "",
  occurredAt: "",
  counterpartyName: "",
  companyEntityId: "",
  affiliateCompanyContractId: "",
  affiliateSettlementFactId: "",
  invoiceRecordId: "",
  evidenceReference: "",
  fundOpeningTreatment: "" as "" | FundReceiptOpeningTreatment,
  correctionReason: "",
  confirmationPassword: "",
  confirmationActionId: crypto.randomUUID(),
  selfReviewReason: "",
  skipFundBalanceOnCrossCorrection: false,
  fundBalanceSkippedReason: ""
});

const overpaid = computed(() => summary.value?.overpaidCents ?? "0");
const hasOverpaid = computed(() => overpaid.value !== "0");
const isRemittanceTarget = computed(
  () => correctionTarget.value?.kind === "affiliate_remittance_to_company"
);

function formatRemittanceContractLabel(contract: {
  companyEntityNameSnapshot: string;
  contractReference: string;
  contractName?: string | null;
}) {
  const company = contract.companyEntityNameSnapshot.trim();
  const ref = contract.contractReference.trim();
  const name = contract.contractName?.trim() ?? "";
  const parts = [company, ref];
  if (name && name !== ref) {
    parts.push(name);
  }
  return parts.filter(Boolean).join(" · ");
}

const selectedRemittanceContract = computed(() =>
  remittanceReferenceOptions.value?.affiliateCompanyContracts.find(
    (contract) => contract.id === correctionForm.affiliateCompanyContractId
  )
);
const remittanceContractOptions = computed(() =>
  (remittanceReferenceOptions.value?.affiliateCompanyContracts ?? []).map((contract) => ({
    label: formatRemittanceContractLabel(contract),
    value: contract.id
  }))
);
const remittanceSettlements = computed(() =>
  (remittanceReferenceOptions.value?.affiliateSettlements ?? []).filter(
    (settlement) =>
      Boolean(correctionForm.affiliateCompanyContractId) &&
      settlement.affiliateCompanyContractId === correctionForm.affiliateCompanyContractId
  )
);
const latestRemittanceSettlement = computed(
  () => remittanceSettlements.value[0] ?? null
);
const remittanceSettlementDisplayText = computed(() => {
  if (!selectedRemittanceContract.value) {
    return "选择我方合同后自动识别最新累计结算";
  }
  const latest = latestRemittanceSettlement.value;
  if (!latest) {
    return "暂无已生效结算（按预收/无结算工程款直接入账）";
  }
  return `最新累计结算：${latest.periodLabel} · ${formatYuan(latest.amountCents)}`;
});
const remittanceInvoiceOptions = computed(() => {
  const selectedContract = selectedRemittanceContract.value;
  return (remittanceReferenceOptions.value?.invoices ?? [])
    .filter(
      (invoice) =>
        !selectedContract ||
        invoice.sellerName === selectedContract.companyEntityNameSnapshot
    )
    .map((invoice) => ({
      label: `${[invoice.invoiceCode, invoice.invoiceNumber].filter(Boolean).join("/") || invoice.externalIdentifier || invoice.id} · ${formatYuan(invoice.totalAmountCents)}`,
      value: invoice.id
    }));
});

const showSameDateOpeningSelector = computed(() => {
  if (!isRemittanceTarget.value) return false;
  const ctx = remittanceCompanyContext.value;
  if (!ctx?.hasOpening || !ctx.asOfDate || !correctionForm.occurredAt) return false;
  return correctionForm.occurredAt === ctx.asOfDate && ctx.allowedTreatments.length > 0;
});

const remittanceFundLinkageNotice = computed(() => {
  if (!isRemittanceTarget.value) return "";
  const orig = originalRemittanceFact.value;
  if (!orig) {
    return "资金联动影响提示：对上合同收款（转我方）更正采用「反转 + 重登」；同公司改金额将按净差额同步调整收款公司资金余额与来源批次，换收款公司或日期改至核对日前将全额回退原账户余额与批次；若原入账后做过「余额核对更正」，将触发跨余额更正预警。";
  }
  if (orig.fundBalanceSkippedReason) {
    return `原收款此前已标记纯业务调整（原因：${orig.fundBalanceSkippedReason}）；本次更正将继续仅调整项目经营台账，不会自动回退或重加收款公司余额。`;
  }
  if (orig.fundOpeningTreatment === "post_opening_add") {
    const targetCompanyId = correctionForm.companyEntityId || orig.companyEntityId;
    const sameCompany = Boolean(targetCompanyId && targetCompanyId === orig.companyEntityId);
    if (!sameCompany) {
      return "资金联动影响提示：变更收款公司后，财务主管确认时将先从原收款公司全额扣回原入账余额与项目来源批次，再按新收款公司核对基准日决定是否增加新账户余额。";
    }
    const asOfDate = remittanceCompanyContext.value?.asOfDate ?? orig.fundAnchorAsOfDate;
    const movesToHistorical =
      correctionForm.fundOpeningTreatment === "included_in_opening" ||
      Boolean(asOfDate && correctionForm.occurredAt && correctionForm.occurredAt < asOfDate);
    if (movesToHistorical) {
      return `资金联动影响提示：将到账口径改回核对基准日（${asOfDate ?? "—"}）之前（已含期初，不动余额）后，财务主管确认时将从原收款公司全额扣回原入账余额与对应项目来源批次。`;
    }
    return "资金联动影响提示：同公司仅修改金额时，财务主管确认后将按新旧金额净差额同步调增或调减收款公司资金余额及原项目来源批次（调减需原批次后代可用余额充足）。";
  }
  const asOfDate = remittanceCompanyContext.value?.asOfDate ?? orig.fundAnchorAsOfDate;
  const movesToPostOpening =
    correctionForm.fundOpeningTreatment === "post_opening_add" ||
    Boolean(asOfDate && correctionForm.occurredAt && correctionForm.occurredAt > asOfDate);
  if (movesToPostOpening) {
    return "资金联动影响提示：原收款为「已含当前核对余额（不动余额）」，更正至核对日后实收后，财务主管确认时将按新金额同步增加收款公司余额并新建项目来源批次。";
  }
  return "资金联动影响提示：原收款为「已含当前核对余额（不动余额）」，更正后仍不晚于核对基准日且不触发动余额时，仅更新项目经营与对上台账，不改写账户余额。";
});

function formatYuan(value: string | null | undefined) {
  return formatCentsDisplay(value);
}
function sourceLabel(entry: ProjectConstructionEnterprisePaidEntryReadModel) {
  return entry.kind === "downstream_payment" ? "施工企业付下游" : "施工企业转我方";
}
function dateText(value: string) {
  return formatBeijingDate(value);
}

async function load(reset = true) {
  loading.value = true;
  error.value = "";
  try {
    const [result, capability] = await Promise.all([
      fetchConstructionEnterprisePaid(props.projectId, {
        cursor: reset ? undefined : nextCursor.value ?? undefined,
        pageSize: 100
      }),
      reset && canFetchCorrectionCapability.value
        ? fetchConstructionPaymentCorrectionCapability(props.projectId)
        : Promise.resolve({
            availableActions: reset ? [] : correctionCapability.value
          })
    ]);
    correctionCapability.value = capability.availableActions;
    items.value = reset ? result.items : [...items.value, ...result.items];
    summary.value = result.summary;
    nextCursor.value = result.nextCursor;
  } catch (loadError) {
    error.value = formatUnknownApiError(loadError, "施工企业已付明细读取失败");
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return;
    message.value = "";
    void load(true);
  },
  { immediate: true }
);

watch(correctionVisible, (open) => {
  if (!open) {
    correctionForm.confirmationPassword = "";
  }
});

async function refreshRemittanceCompanyContext() {
  const companyId = correctionForm.companyEntityId.trim();
  const occurredAt = correctionForm.occurredAt.trim();
  remittanceCompanyContext.value = null;
  if (
    !correctionVisible.value ||
    !isRemittanceTarget.value ||
    !canFetchCompanyContext.value ||
    !companyId
  ) {
    return;
  }
  const seq = ++remittanceContextSeq;
  try {
    const validDate = /^\d{4}-\d{2}-\d{2}$/u.test(occurredAt);
    const ctx = await fetchUpwardRemittanceCompanyContext(
      companyId,
      validDate ? occurredAt : undefined
    );
    if (seq !== remittanceContextSeq) return;
    remittanceCompanyContext.value = ctx;
    if (ctx.asOfDate && validDate) {
      if (occurredAt < ctx.asOfDate) {
        correctionForm.fundOpeningTreatment = ctx.allowedTreatments.includes("included_in_opening")
          ? "included_in_opening"
          : "";
      } else if (occurredAt > ctx.asOfDate) {
        correctionForm.fundOpeningTreatment = ctx.allowedTreatments.includes("post_opening_add")
          ? "post_opening_add"
          : "";
      } else if (
        !correctionForm.fundOpeningTreatment ||
        !ctx.allowedTreatments.includes(correctionForm.fundOpeningTreatment)
      ) {
        correctionForm.fundOpeningTreatment =
          ctx.recommendedTreatment ?? ctx.allowedTreatments[0] ?? "";
      }
    }
  } catch {
    if (seq === remittanceContextSeq) {
      remittanceCompanyContext.value = null;
    }
  }
}

watch(
  [
    correctionVisible,
    correctionStage,
    () => correctionForm.companyEntityId,
    () => correctionForm.occurredAt
  ],
  () => {
    if (correctionVisible.value && correctionStage.value === "request" && isRemittanceTarget.value) {
      void refreshRemittanceCompanyContext();
    }
  }
);

function handleRemittanceContractChange(contractId: string) {
  correctionForm.affiliateCompanyContractId = contractId;
  const contract = remittanceReferenceOptions.value?.affiliateCompanyContracts.find(
    (item) => item.id === contractId
  );
  correctionForm.companyEntityId = contract?.companyEntityId ?? "";
  correctionForm.affiliateSettlementFactId = contract
    ? (latestRemittanceSettlement.value?.id ?? "")
    : "";
  if (
    !contract ||
    (correctionForm.invoiceRecordId &&
      !remittanceInvoiceOptions.value.some((opt) => opt.value === correctionForm.invoiceRecordId))
  ) {
    correctionForm.invoiceRecordId = "";
  }
}

function canRequestCorrection(entry: ProjectConstructionEnterprisePaidEntryReadModel) {
  if (isAccountantReadonly.value) return false;
  if (entry.direction === "decrease") return false;
  if (entry.correctable === false || entry.hasConfirmedReversal || entry.pendingCorrection) {
    return false;
  }
  if (!correctionCapability.value.includes("request_construction_payment_correction")) {
    return false;
  }
  if (entry.kind === "affiliate_remittance_to_company") {
    return (
      roleSet.value.has("finance_staff") ||
      roleSet.value.has("comprehensive_director") ||
      roleSet.value.has("finance_director")
    );
  }
  return roleSet.value.has("comprehensive_director") || roleSet.value.has("finance_director");
}
function canConfirmCorrection() {
  return (
    props.canConfirm &&
    correctionCapability.value.includes(
      "confirm_construction_payment_correction"
    )
  );
}
function canConfirmPendingCorrection(entry: ProjectConstructionEnterprisePaidEntryReadModel) {
  return Boolean(entry.pendingCorrection) && canConfirmCorrection();
}

async function loadOriginalRemittanceMetadata(entryId: string) {
  try {
    const [factsPage, refOptions] = await Promise.all([
      fetchProjectUpstreamFundFacts(props.projectId, { pageSize: 200 }),
      fetchProjectUpstreamFundReferenceOptions(props.projectId)
    ]);
    if (correctionTarget.value?.id !== entryId) return;
    remittanceReferenceOptions.value = refOptions;
    const matched = factsPage.items.find((fact) => fact.id === entryId) ?? null;
    originalRemittanceFact.value = matched;
    if (matched) {
      correctionForm.companyEntityId = matched.companyEntityId ?? "";
      correctionForm.affiliateCompanyContractId = matched.affiliateCompanyContractId ?? "";
      correctionForm.affiliateSettlementFactId = matched.affiliateCompanyContractId
        ? (latestRemittanceSettlement.value?.id ?? "")
        : "";
      correctionForm.invoiceRecordId = matched.invoiceRecordId ?? "";
      correctionForm.evidenceReference = matched.evidenceReference ?? "";
      correctionForm.fundOpeningTreatment = matched.fundOpeningTreatment ?? "";
      await refreshRemittanceCompanyContext();
    }
  } catch {
    // Non-blocking enrichment: requestCorrection still validates and returns crossedCorrection.
  }
}

function openCorrection(entry: ProjectConstructionEnterprisePaidEntryReadModel) {
  correctionTarget.value = entry;
  correctionStage.value = "request";
  correctionError.value = "";
  idempotencyKey.value = crypto.randomUUID();
  originalRemittanceFact.value = null;
  remittanceReferenceOptions.value = null;
  remittanceCompanyContext.value = null;
  crossedCorrection.value = false;
  crossCorrectionWarning.value = "";
  targetOpeningTreatment.value = null;
  correctionForm.amountYuan = centsTextToInputYuanText(
    entry.direction === "decrease"
      ? `-${entry.amountCents.replace("-", "")}`
      : entry.amountCents
  );
  correctionForm.occurredAt = dateText(entry.occurredAt);
  correctionForm.counterpartyName = entry.counterpartyName;
  correctionForm.companyEntityId = "";
  correctionForm.affiliateCompanyContractId = "";
  correctionForm.affiliateSettlementFactId = "";
  correctionForm.invoiceRecordId = "";
  correctionForm.evidenceReference = "";
  correctionForm.fundOpeningTreatment = "";
  correctionForm.correctionReason = "";
  correctionForm.confirmationPassword = "";
  correctionForm.confirmationActionId = crypto.randomUUID();
  correctionForm.selfReviewReason = "";
  correctionForm.skipFundBalanceOnCrossCorrection = false;
  correctionForm.fundBalanceSkippedReason = "";
  correctionVisible.value = true;
  if (entry.kind === "affiliate_remittance_to_company") {
    void loadOriginalRemittanceMetadata(entry.id);
  }
}

function openConfirmPendingCorrection(entry: ProjectConstructionEnterprisePaidEntryReadModel) {
  const pending = entry.pendingCorrection;
  if (!pending) return;
  correctionTarget.value = entry;
  correctionStage.value = "confirm";
  correctionError.value = "";
  originalRemittanceFact.value = null;
  remittanceReferenceOptions.value = null;
  remittanceCompanyContext.value = null;
  crossedCorrection.value = false;
  crossCorrectionWarning.value = "";
  targetOpeningTreatment.value = null;
  correctionForm.amountYuan = centsTextToInputYuanText(pending.amountCents);
  correctionForm.occurredAt = dateText(pending.occurredAt);
  correctionForm.counterpartyName = pending.counterpartyName;
  correctionForm.companyEntityId = pending.companyEntityId ?? "";
  correctionForm.affiliateCompanyContractId = pending.affiliateCompanyContractId ?? "";
  correctionForm.affiliateSettlementFactId = "";
  correctionForm.invoiceRecordId = "";
  correctionForm.evidenceReference = pending.evidenceReference ?? "";
  correctionForm.fundOpeningTreatment = "";
  correctionForm.correctionReason = "";
  correctionForm.confirmationPassword = "";
  correctionForm.confirmationActionId = crypto.randomUUID();
  correctionForm.selfReviewReason = "";
  correctionForm.skipFundBalanceOnCrossCorrection = false;
  correctionForm.fundBalanceSkippedReason = "";
  correctionVisible.value = true;
  if (entry.kind === "affiliate_remittance_to_company") {
    void fetchProjectUpstreamFundReferenceOptions(props.projectId)
      .then((refOptions) => {
        if (correctionTarget.value?.id === entry.id) {
          remittanceReferenceOptions.value = refOptions;
        }
      })
      .catch(() => undefined);
  }
}

async function requestCorrectionWithCapability(
  projectId: string,
  body: RequestConstructionPaymentCorrectionPayload
) {
  const capability = await fetchConstructionPaymentCorrectionCapability(projectId);
  const allowed = capability.availableActions.includes(
    "request_construction_payment_correction"
  );
  if (!allowed) throw new Error("当前账号不能提出施工企业付款更正");
  return requestConstructionPaymentCorrection(projectId, body);
}

async function confirmCorrectionWithCapability(
  projectId: string,
  sourceType: "downstream_payment" | "affiliate_remittance_to_company",
  originalFactId: string,
  body: ConfirmConstructionPaymentCorrectionPayload
) {
  const capability = await fetchConstructionPaymentCorrectionCapability(projectId);
  const allowed = capability.availableActions.includes(
    "confirm_construction_payment_correction"
  );
  if (!allowed) throw new Error("施工企业付款更正必须由财务主管确认");
  return confirmConstructionPaymentCorrection(
    projectId,
    sourceType,
    originalFactId,
    body
  );
}

async function submitCorrectionRequest() {
  const entry = correctionTarget.value;
  if (!entry || !canRequestCorrection(entry)) return;
  correctionSubmitting.value = true;
  correctionError.value = "";
  try {
    if (!correctionForm.correctionReason.trim()) throw new Error("请填写更正原因");
    if (
      entry.kind === "affiliate_remittance_to_company" &&
      remittanceReferenceOptions.value &&
      (correctionForm.affiliateCompanyContractId ||
        originalRemittanceFact.value?.affiliateCompanyContractId)
    ) {
      if (!correctionForm.affiliateCompanyContractId) {
        throw new Error("请选择更正后的我方合同");
      }
    }
    const matchingContext =
      remittanceCompanyContext.value &&
      remittanceCompanyContext.value.companyEntityId === correctionForm.companyEntityId.trim() &&
      remittanceCompanyContext.value.occurredOn === correctionForm.occurredAt.trim()
        ? remittanceCompanyContext.value
        : null;
    const validatedOpeningTreatment =
      showSameDateOpeningSelector.value &&
      matchingContext &&
      correctionForm.fundOpeningTreatment &&
      matchingContext.allowedTreatments.includes(correctionForm.fundOpeningTreatment)
        ? correctionForm.fundOpeningTreatment
        : undefined;
    const response = await requestCorrectionWithCapability(props.projectId, {
      sourceType:
        entry.kind === "downstream_payment"
          ? "downstream_payment"
          : "affiliate_remittance_to_company",
      originalFactId: entry.id,
      correctionReason: correctionForm.correctionReason.trim(),
      idempotencyKey: idempotencyKey.value,
      amountCents: correctionForm.amountYuan.trim()
        ? yuanTextToCentsText(correctionForm.amountYuan.trim())
        : undefined,
      occurredAt: correctionForm.occurredAt || undefined,
      counterpartyName:
        entry.kind === "downstream_payment"
          ? correctionForm.counterpartyName || undefined
          : selectedRemittanceContract.value?.companyEntityNameSnapshot || undefined,
      ...(entry.kind === "affiliate_remittance_to_company"
        ? {
            ...(correctionForm.companyEntityId
              ? { companyEntityId: correctionForm.companyEntityId }
              : {}),
            ...(correctionForm.affiliateCompanyContractId
              ? { affiliateCompanyContractId: correctionForm.affiliateCompanyContractId }
              : {}),
            ...(remittanceReferenceOptions.value && correctionForm.affiliateCompanyContractId
              ? {
                  affiliateSettlementFactId: correctionForm.affiliateSettlementFactId || null,
                  invoiceRecordId: correctionForm.invoiceRecordId || null
                }
              : {
                  ...(correctionForm.affiliateSettlementFactId
                    ? { affiliateSettlementFactId: correctionForm.affiliateSettlementFactId }
                    : {}),
                  ...(correctionForm.invoiceRecordId
                    ? { invoiceRecordId: correctionForm.invoiceRecordId }
                    : {})
                }),
            ...(correctionForm.evidenceReference.trim()
              ? { evidenceReference: correctionForm.evidenceReference.trim() }
              : {}),
            ...(validatedOpeningTreatment
              ? { fundOpeningTreatment: validatedOpeningTreatment }
              : {})
          }
        : {})
    });
    crossedCorrection.value = Boolean(response.crossedCorrection);
    crossCorrectionWarning.value = response.crossCorrectionWarning ?? "";
    targetOpeningTreatment.value = response.targetOpeningTreatment ?? null;
    correctionStage.value = "confirm";
    correctionError.value = "";
    message.value = crossedCorrection.value
      ? "更正已提出并检测到跨「余额核对更正」：须由财务主管核实余额后勾选仅更正业务台账并密码确认。"
      : "更正已提出（反转 + 重登），等待财务主管确认。";
    await load(true);
    emit("saved");
  } catch (submitError) {
    correctionError.value = formatUnknownApiError(submitError, "施工企业付款更正提出失败");
  } finally {
    correctionSubmitting.value = false;
  }
}

async function submitCorrectionConfirmation() {
  const entry = correctionTarget.value;
  if (!entry) return;
  correctionSubmitting.value = true;
  correctionError.value = "";
  try {
    if (!canConfirmCorrection()) throw new Error("施工企业付款更正必须由财务主管确认");
    if (crossedCorrection.value) {
      if (!correctionForm.skipFundBalanceOnCrossCorrection) {
        throw new Error(
          "原收款已跨「余额核对更正」，请先核实账户余额并勾选「已核实当前余额无需回退，仅更正业务台账」"
        );
      }
      if (!correctionForm.fundBalanceSkippedReason.trim()) {
        throw new Error("请填写跨余额核对更正纯业务调整说明");
      }
    }
    if (!correctionForm.confirmationPassword.trim()) throw new Error("请输入当前登录密码");
    await confirmCorrectionWithCapability(
      props.projectId,
      entry.kind === "downstream_payment"
        ? "downstream_payment"
        : "affiliate_remittance_to_company",
      entry.id,
      {
        confirmationPassword: correctionForm.confirmationPassword,
        confirmationActionId: correctionForm.confirmationActionId,
        selfReviewReason: correctionForm.selfReviewReason.trim() || undefined,
        ...(crossedCorrection.value
          ? {
              skipFundBalanceOnCrossCorrection:
                correctionForm.skipFundBalanceOnCrossCorrection,
              fundBalanceSkippedReason:
                correctionForm.fundBalanceSkippedReason.trim()
            }
          : {})
      }
    );
    correctionForm.confirmationPassword = "";
    correctionVisible.value = false;
    message.value = crossedCorrection.value
      ? "更正已确认；原记录保留，已仅更新项目经营与对上台账（未改动已校准账户余额）。"
      : "更正已确认；原记录保留，施工企业已付、资金账户余额与项目资金汇总同步更新。";
    await load(true);
    emit("saved");
  } catch (submitError) {
    if (
      submitError instanceof CoreFlowApiError &&
      submitError.code === "CROSS_CORRECTION_CONFIRMATION_REQUIRED"
    ) {
      crossedCorrection.value = true;
      crossCorrectionWarning.value = submitError.message;
    }
    correctionError.value = formatUnknownApiError(submitError, "施工企业付款更正确认失败");
  } finally {
    correctionSubmitting.value = false;
  }
}
</script>

<template>
  <JgSlideDrawer
    v-model:visible="visible"
    title="施工企业已付金额"
    size="xl"
  >
    <div class="construction-paid-drawer jg-surface-panel">
      <div class="construction-paid-drawer__help-row">
        <span>施工企业已付口径</span>
        <JgBusinessHelp
          title="施工企业已付口径说明"
          text="施工企业已付 = 施工企业直接付下游 + 施工企业转我方。它与「项目对外支付」成对定义、口径不同，不可相加；我方收到后再付下游不计入本口径。"
        />
      </div>
      <t-alert
        v-if="isAccountantReadonly"
        theme="info"
        message="当前为会计只读查账视图：仅可查阅施工企业已付明细，不能发起或确认更正。"
      />
      <t-alert
        v-if="hasOverpaid"
        theme="warning"
        :message="`当前结算账本存在超付 ${formatYuan(overpaid)}：真实金额未改写，仅提示。`"
      />
      <t-alert
        v-if="message"
        theme="success"
        :message="message"
      />
      <t-alert
        v-if="error"
        theme="warning"
        :message="error"
      />

      <div
        v-if="summary"
        class="construction-paid-drawer__summary"
      >
        <div>
          <span>施工企业已付金额</span>
          <strong>{{ formatYuan(summary.paidCents) }}</strong>
        </div>
        <div>
          <span>其中付下游</span>
          <strong>{{ formatYuan(summary.downstreamCents) }}</strong>
        </div>
        <div>
          <span>其中转我方</span>
          <strong>{{ formatYuan(summary.remittanceCents) }}</strong>
        </div>
        <div>
          <span>超付提示</span>
          <strong>{{ formatYuan(summary.overpaidCents) }}</strong>
        </div>
      </div>

      <div
        v-if="!isCompact"
        class="jg-table-region construction-paid-drawer__table"
      >
        <t-table
          row-key="id"
          :data="items"
          :columns="[
            { colKey: 'counterpartyName', title: '收款方' },
            { colKey: 'source', title: '来源', width: 150 },
            { colKey: 'occurredAt', title: '时间', width: 120 },
            { colKey: 'amount', title: '金额', width: 150, align: 'right' },
            { colKey: 'overpaid', title: '超付提示', width: 130 },
            { colKey: 'actions', title: '操作', width: 130 }
          ]"
          :loading="loading"
          size="small"
        >
          <template #source="{ row }">
            {{ sourceLabel(row) }}
          </template>
          <template #occurredAt="{ row }">
            {{ dateText(row.occurredAt) }}
          </template>
          <template #amount="{ row }">
            <span :class="{ 'construction-paid-drawer__negative': row.direction === 'decrease' }">
              {{ row.direction === "decrease" ? "-" : "" }}{{ formatYuan(row.amountCents.replace("-", "")) }}
            </span>
          </template>
          <template #overpaid="{ row }">
            <t-tag
              v-if="row.overpaidCents !== '0'"
              theme="warning"
              variant="light"
            >
              {{ formatYuan(row.overpaidCents) }}
            </t-tag>
            <span v-else>—</span>
          </template>
          <template #actions="{ row }">
            <t-button
              v-if="canConfirmPendingCorrection(row)"
              size="small"
              theme="primary"
              variant="text"
              @click="openConfirmPendingCorrection(row)"
            >
              确认更正
            </t-button>
            <JgStatusTag
              v-else-if="row.pendingCorrection"
              tone="warning"
              label="更正待确认"
            />
            <t-button
              v-else-if="canRequestCorrection(row)"
              size="small"
              variant="text"
              @click="openCorrection(row)"
            >
              更正
            </t-button>
            <JgStatusTag
              v-else-if="row.hasConfirmedReversal"
              tone="default"
              label="已冲正"
            />
            <span v-else>—</span>
          </template>
        </t-table>
      </div>
      <div
        v-else
        class="construction-paid-drawer__mobile"
      >
        <p
          v-if="items.length === 0 && !loading"
          class="construction-paid-drawer__empty"
        >
          暂无施工企业已付记录
        </p>
        <article
          v-for="row in items"
          :key="row.id"
          class="construction-paid-drawer__card"
        >
          <div class="construction-paid-drawer__card-head">
            <strong>{{ row.counterpartyName || "—" }}</strong>
            <strong :class="['jg-money', { 'construction-paid-drawer__negative': row.direction === 'decrease' }]">
              {{ row.direction === "decrease" ? "-" : "" }}{{ formatYuan(row.amountCents.replace("-", "")) }}
            </strong>
          </div>
          <div class="construction-paid-drawer__card-meta">
            <span>{{ sourceLabel(row) }} · {{ dateText(row.occurredAt) }}</span>
            <t-tag
              v-if="row.overpaidCents !== '0'"
              theme="warning"
              variant="light"
              size="small"
            >
              超付 {{ formatYuan(row.overpaidCents) }}
            </t-tag>
            <JgStatusTag
              v-if="row.pendingCorrection && !canConfirmPendingCorrection(row)"
              tone="warning"
              label="更正待确认"
            />
            <JgStatusTag
              v-else-if="row.hasConfirmedReversal"
              tone="default"
              label="已冲正"
            />
          </div>
          <div
            v-if="canConfirmPendingCorrection(row) || canRequestCorrection(row)"
            class="construction-paid-drawer__card-actions"
          >
            <t-button
              v-if="canConfirmPendingCorrection(row)"
              size="small"
              theme="primary"
              variant="outline"
              @click="openConfirmPendingCorrection(row)"
            >
              确认更正
            </t-button>
            <t-button
              v-else-if="canRequestCorrection(row)"
              size="small"
              variant="outline"
              @click="openCorrection(row)"
            >
              更正
            </t-button>
          </div>
        </article>
      </div>

      <t-button
        v-if="nextCursor"
        variant="outline"
        :loading="loading"
        @click="load(false)"
      >
        加载更多
      </t-button>
    </div>

    <t-dialog
      v-model:visible="correctionVisible"
      attach="body"
      header="更正施工企业付款"
      width="620px"
      :confirm-btn="{
        content: correctionStage === 'request' ? '提出更正' : '财务主管确认',
        loading: correctionSubmitting,
        disabled: correctionStage === 'confirm' && !canConfirmCorrection()
      }"
      @confirm="correctionStage === 'request' ? submitCorrectionRequest() : submitCorrectionConfirmation()"
    >
      <div class="construction-paid-drawer__correction">
        <t-alert
          v-if="isRemittanceTarget"
          theme="info"
          title="对上收款资金联动影响说明"
          :message="remittanceFundLinkageNotice"
        />
        <t-alert
          v-if="correctionStage === 'confirm' && !canConfirmCorrection()"
          theme="warning"
          message="更正已提出，须由财务主管在本人账号下确认。"
        />
        <t-alert
          v-else-if="correctionStage === 'confirm'"
          theme="success"
          :message="crossedCorrection
            ? '更正已提出并检测到跨「余额核对更正」：须由财务主管核实余额后勾选仅更正业务台账并密码确认。'
            : '更正已提出（反转 + 重登），等待财务主管确认。'"
        />
        <label>
          更正后金额（元）
          <JgMoneyInput
            v-model="correctionForm.amountYuan"
            unit="yuan"
            required
            :disabled="correctionStage === 'confirm'"
          />
        </label>
        <label>
          更正后业务日期
          <t-date-picker
            v-model="correctionForm.occurredAt"
            value-type="YYYY-MM-DD"
            format="YYYY-MM-DD"
            :disabled="correctionStage === 'confirm'"
          />
        </label>
        <label v-if="correctionTarget?.kind === 'downstream_payment'">
          更正后收款方
          <t-input
            v-model="correctionForm.counterpartyName"
            :disabled="correctionStage === 'confirm'"
          />
        </label>
        <template v-if="isRemittanceTarget && remittanceReferenceOptions">
          <label>
            更正后我方合同（切换合同可变更收款公司）
            <t-select
              :model-value="correctionForm.affiliateCompanyContractId"
              :options="remittanceContractOptions"
              :disabled="correctionStage === 'confirm'"
              placeholder="保持原合同或切换我方合同"
              @update:model-value="handleRemittanceContractChange(String($event ?? ''))"
            />
          </label>
          <div class="construction-paid-drawer__settlement-summary">
            <span>对应累计结算（自动识别）</span>
            <strong>{{ remittanceSettlementDisplayText }}</strong>
          </div>
          <label>
            更正后对应发票（选填）
            <t-select
              :model-value="correctionForm.invoiceRecordId"
              clearable
              :options="remittanceInvoiceOptions"
              :disabled="correctionStage === 'confirm'"
              :placeholder="
                !correctionForm.affiliateCompanyContractId
                  ? '请先选择我方合同'
                  : remittanceInvoiceOptions.length === 0
                    ? '该公司暂无可用有效发票（可不选）'
                    : '选填，保持原发票或重新选择'
              "
              @update:model-value="correctionForm.invoiceRecordId = String($event ?? '')"
            />
          </label>
        </template>
        <label v-if="isRemittanceTarget">
          更正后核对文字依据
          <t-input
            v-model="correctionForm.evidenceReference"
            maxlength="500"
            :disabled="correctionStage === 'confirm'"
            placeholder="请保留或更新银行回单号 / 对账摘要"
          />
        </label>
        <label v-if="showSameDateOpeningSelector">
          到账日期恰等于核对基准日，请确认口径
          <t-radio-group
            v-model="correctionForm.fundOpeningTreatment"
            :disabled="correctionStage === 'confirm'"
          >
            <t-radio
              value="included_in_opening"
              :disabled="!remittanceCompanyContext?.canRegisterHistorical"
            >
              已含当前核对余额（不动余额）
            </t-radio>
            <t-radio
              value="post_opening_add"
              :disabled="!remittanceCompanyContext?.canRegisterPostOpening"
            >
              核对后实收（联动调整余额）
            </t-radio>
          </t-radio-group>
        </label>
        <label v-if="correctionStage === 'request' || correctionForm.correctionReason">
          更正原因
          <t-input
            v-model="correctionForm.correctionReason"
            maxlength="500"
            :disabled="correctionStage === 'confirm'"
          />
        </label>
        <template v-if="correctionStage === 'confirm'">
          <t-alert
            theme="info"
            message="更正采用「反转 + 重登」：原记录保留，反向事实冲回后重登正确值；确认后两端汇总同步。"
          />
          <template v-if="crossedCorrection">
            <t-alert
              theme="warning"
              title="跨「余额核对更正」预警：严禁自动回退余额"
              :message="crossCorrectionWarning || '原收款入账后，收款公司账户已发生过已确认的「余额核对更正」，系统严禁自动回退或重加账户余额。'"
            />
            <div
              v-if="canConfirmCorrection()"
              class="construction-paid-drawer__cross-guard"
            >
              <t-checkbox v-model="correctionForm.skipFundBalanceOnCrossCorrection">
                已核实当前余额无需回退，仅更正业务台账
              </t-checkbox>
              <label>
                跨余额更正纯业务调整说明（勾选后必填）
                <t-input
                  v-model="correctionForm.fundBalanceSkippedReason"
                  maxlength="500"
                  placeholder="例如：2026-08-20 已核对过公司最新银行余额，本次仅修正业务台账记录"
                />
              </label>
            </div>
          </template>
          <label>
            自审原因（本人提出并确认时必填）
            <t-input
              v-model="correctionForm.selfReviewReason"
              maxlength="500"
            />
          </label>
          <label>
            当前登录密码（绝不缓存本地）
            <t-input
              v-model="correctionForm.confirmationPassword"
              type="password"
              autocomplete="current-password"
            />
          </label>
        </template>
        <t-alert
          v-if="correctionError"
          theme="warning"
          :message="correctionError"
        />
      </div>
    </t-dialog>
  </JgSlideDrawer>
</template>

<style scoped>
.construction-paid-drawer {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  min-width: 0;
}
.construction-paid-drawer > * {
  min-width: 0;
}
.construction-paid-drawer__table {
  min-width: 0;
  max-width: 100%;
}
.construction-paid-drawer__summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  min-width: 0;
}
.construction-paid-drawer__summary div {
  display: grid;
  gap: 6px;
  min-width: 0;
  padding: 12px;
  background: var(--jg-color-bg-muted);
  border-radius: var(--jg-radius-panel);
}
.construction-paid-drawer__summary span {
  color: var(--jg-color-text-secondary);
  font-size: 13px;
}
.construction-paid-drawer__summary strong {
  font-size: 18px;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.construction-paid-drawer__mobile {
  display: grid;
  gap: var(--jg-space-sm);
}
.construction-paid-drawer__empty {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.construction-paid-drawer__card {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}
.construction-paid-drawer__card-head,
.construction-paid-drawer__card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}
.construction-paid-drawer__card-head strong {
  overflow-wrap: anywhere;
}
.construction-paid-drawer__card-meta span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.construction-paid-drawer__card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  margin-top: var(--jg-space-xs);
}
.construction-paid-drawer__negative {
  color: var(--jg-color-danger);
}
.construction-paid-drawer__correction {
  display: grid;
  gap: 12px;
}
.construction-paid-drawer__correction label {
  display: grid;
  gap: 6px;
  font-size: 13px;
  color: var(--jg-color-text-secondary);
}
.construction-paid-drawer__settlement-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.construction-paid-drawer__settlement-summary strong {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}
.construction-paid-drawer__cross-guard {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-warning-soft);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}
@media (max-width: 767px) {
  .construction-paid-drawer__summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .construction-paid-drawer__summary strong {
    font-size: var(--jg-font-size-section-title);
  }
}
</style>
