<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { useAuthStore } from "../../../auth/auth.store";
import JgFileUploader, {
  type JgFileUploadResult,
  type JgUploaderFileItem
} from "../../../components/JgFileUploader.vue";
import JgBusinessHelp from "../../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import { CoreFlowApiError } from "../../../api/core-flow-http.helpers";
import type { FundReceiptOpeningTreatment } from "../../../api/fund-account-advance.api";
import {
  fetchProjectAffiliateBusinessFacts,
  fetchProjectAffiliateRecordCapability,
  fetchProjectUpstreamFundRecordCapability,
  fetchProjectUpstreamFundReferenceOptions,
  recordProjectAffiliatePaymentFact,
  recordProjectUpstreamFundFact,
  uploadProjectAffiliatePaymentPrivateFile,
  uploadProjectUpstreamFundPrivateFile,
  type ProjectAffiliateContractFactReadModel,
  type ProjectAffiliatePaymentRequestOptionReadModel,
  type ProjectAffiliateSettlementFactReadModel,
  type ProjectUpstreamFundReferenceOptionsReadModel,
  type RecordProjectAffiliatePaymentFactPayload,
  type RecordProjectUpstreamFundFactPayload
} from "../../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { formatCentsDisplay, yuanTextToCentsText } from "../../../lib/money";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import { todayBeijingDate } from "../../../lib/date-display";
import { discardUnlinkedPrivateFileWithCapability } from "../../../lib/unlinked-file-cleanup";
import UpwardRemittanceFundLinkagePanel from "./UpwardRemittanceFundLinkagePanel.vue";
import { useUpwardRemittanceFundLinkage } from "./useUpwardRemittanceFundLinkage";

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
}>();
const emit = defineEmits<{
  "update:modelValue": [visible: boolean];
  saved: [];
}>();

type Branch = "downstream" | "remittance";
const branch = ref<Branch>("downstream");
const loading = ref(false);
const submitting = ref(false);
const message = ref("");
const error = ref("");
const openingRequiredError = ref(false);
const contracts = ref<ProjectAffiliateContractFactReadModel[]>([]);
const settlements = ref<ProjectAffiliateSettlementFactReadModel[]>([]);
const reference = ref<ProjectUpstreamFundReferenceOptionsReadModel | null>(null);
const paymentRequestOptions = ref<ProjectAffiliatePaymentRequestOptionReadModel[]>([]);
const auth = useAuthStore();
const evidenceUploading = ref(false);
const stagedEvidenceFiles = ref<JgUploaderFileItem[]>([]);
const uploadedEvidenceFileId = ref("");
const idempotencyKey = ref(crypto.randomUUID());
const paymentCapability = ref<string[]>([]);
const remittanceCapability = ref<string[]>([]);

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
const canRecordDownstream = computed(
  () =>
    !isAccountantReadonly.value &&
    paymentCapability.value.includes("record_affiliate_payment_fact") &&
    (roleSet.value.has("comprehensive_director") || roleSet.value.has("finance_director"))
);
const canRecordRemittance = computed(
  () =>
    !isAccountantReadonly.value &&
    remittanceCapability.value.includes("record_upstream_fund_fact") &&
    (roleSet.value.has("finance_staff") || roleSet.value.has("finance_director"))
);

const downstreamForm = reactive({
  contractLedgerId: "",
  settlementLedgerId: "",
  counterpartyName: "",
  paidAt: today(),
  amountYuan: "",
  externalPaymentReference: "",
  paymentRequestId: "",
  basisType: "written" as "written" | "oral",
  description: ""
});
const remittanceForm = reactive({
  companyEntityId: "",
  affiliateCompanyContractId: "",
  affiliateSettlementFactId: "",
  invoiceRecordId: "",
  counterpartyName: "",
  occurredAt: today(),
  amountYuan: "",
  fundOpeningTreatment: "post_opening_add" as FundReceiptOpeningTreatment,
  evidenceReference: "",
  confirmationPassword: "",
  description: ""
});
const showOptionalRemittanceFields = ref(false);

const remittanceCompanyIdRef = computed(() => remittanceForm.companyEntityId);
const remittanceOccurredAtRef = computed(() => remittanceForm.occurredAt);
const remittanceTreatmentRef = computed({
  get: () => remittanceForm.fundOpeningTreatment,
  set: (value: FundReceiptOpeningTreatment) => {
    remittanceForm.fundOpeningTreatment = value;
  }
});
const remittanceLinkageActive = computed(
  () => props.modelValue && branch.value === "remittance" && canRecordRemittance.value
);
const canFetchCompanyContext = computed(
  () =>
    roleSet.value.has("finance_staff") ||
    roleSet.value.has("finance_director") ||
    roleSet.value.has("finance_accountant")
);

const remittanceLinkage = useUpwardRemittanceFundLinkage({
  companyEntityId: remittanceCompanyIdRef,
  occurredAt: remittanceOccurredAtRef,
  openingTreatment: remittanceTreatmentRef,
  active: remittanceLinkageActive,
  canFetchContext: canFetchCompanyContext
});

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});
const confirmedContracts = computed(() =>
  contracts.value.filter((contract) => contract.status === "confirmed")
);
const confirmedSettlements = computed(() =>
  settlements.value.filter(
    (settlement) =>
      settlement.status === "confirmed" &&
      (branch.value === "downstream"
        ? settlement.contractLedgerId === downstreamForm.contractLedgerId
        : false)
  )
);
const selectedDownstreamContract = computed(() =>
  confirmedContracts.value.find(
    (contract) => contract.id === downstreamForm.contractLedgerId
  )
);
const remittanceContractOptions = computed(() =>
  (reference.value?.affiliateCompanyContracts ?? []).map((contract) => ({
    label: formatRemittanceContractLabel(contract),
    value: contract.id
  }))
);
const remittanceSettlements = computed(() =>
  (reference.value?.affiliateSettlements ?? []).filter(
    (settlement) =>
      Boolean(remittanceForm.affiliateCompanyContractId) &&
      settlement.affiliateCompanyContractId === remittanceForm.affiliateCompanyContractId
  )
);
const latestRemittanceSettlement = computed(
  () => remittanceSettlements.value[0] ?? null
);
const selectedRemittanceContract = computed(() =>
  (reference.value?.affiliateCompanyContracts ?? []).find(
    (contract) => contract.id === remittanceForm.affiliateCompanyContractId
  )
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
const remittanceInvoices = computed(() => {
  const contract = selectedRemittanceContract.value;
  return (reference.value?.invoices ?? []).filter(
    (invoice) => !contract || invoice.sellerName === contract.companyEntityNameSnapshot
  );
});
const remittanceInvoiceOptions = computed(() =>
  remittanceInvoices.value.map((invoice) => ({
    label: `${[invoice.invoiceCode, invoice.invoiceNumber].filter(Boolean).join("/") || invoice.externalIdentifier || invoice.id} · ${formatYuan(invoice.totalAmountCents)}`,
    value: invoice.id
  }))
);

const confirmButtonConfig = computed(() => {
  if (isAccountantReadonly.value || (!canRecordDownstream.value && !canRecordRemittance.value)) {
    return null;
  }
  if (branch.value === "remittance") {
    return {
      content: "核实到账并一步确认",
      loading: submitting.value,
      disabled: loading.value || submitting.value || evidenceUploading.value || !remittanceLinkage.canSubmit.value
    };
  }
  return {
    content: "登记并汇总",
    loading: submitting.value,
    disabled: loading.value || submitting.value || evidenceUploading.value
  };
});

function today() {
  return todayBeijingDate();
}

function formatYuan(value: string | null | undefined) {
  return formatCentsDisplay(value);
}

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

function syncRemittanceSelections() {
  const contract = selectedRemittanceContract.value;
  if (!contract) {
    if (remittanceForm.affiliateCompanyContractId) {
      remittanceForm.affiliateCompanyContractId = "";
    }
    remittanceForm.companyEntityId = "";
    remittanceForm.counterpartyName = "";
    remittanceForm.affiliateSettlementFactId = "";
    remittanceForm.invoiceRecordId = "";
    return;
  }
  remittanceForm.companyEntityId = contract.companyEntityId;
  remittanceForm.counterpartyName = contract.companyEntityNameSnapshot;
  remittanceForm.affiliateSettlementFactId = latestRemittanceSettlement.value?.id ?? "";
  if (
    remittanceForm.invoiceRecordId &&
    !remittanceInvoices.value.some((invoice) => invoice.id === remittanceForm.invoiceRecordId)
  ) {
    remittanceForm.invoiceRecordId = "";
  }
}

function syncDefaultBranch() {
  if (branch.value === "remittance" && !canRecordRemittance.value && canRecordDownstream.value) {
    branch.value = "downstream";
  } else if (branch.value === "downstream" && !canRecordDownstream.value && canRecordRemittance.value) {
    branch.value = "remittance";
  }
}

function discardUploadedEvidenceFile() {
  const staleId = uploadedEvidenceFileId.value;
  uploadedEvidenceFileId.value = "";
  stagedEvidenceFiles.value = [];
  if (staleId) {
    void discardUnlinkedPrivateFileWithCapability(staleId);
  }
}

watch(
  () => branch.value,
  () => {
    discardUploadedEvidenceFile();
  }
);

watch(
  () => props.modelValue,
  async (open) => {
    if (!open) {
      discardUploadedEvidenceFile();
      remittanceForm.confirmationPassword = "";
      return;
    }
    error.value = "";
    message.value = "";
    openingRequiredError.value = false;
    discardUploadedEvidenceFile();
    remittanceForm.confirmationPassword = "";
    showOptionalRemittanceFields.value = false;
    idempotencyKey.value = crypto.randomUUID();
    loading.value = true;
    try {
      const [facts, options, paymentActions, remittanceActions] =
        await Promise.all([
          fetchProjectAffiliateBusinessFacts(props.projectId),
          fetchProjectUpstreamFundReferenceOptions(props.projectId),
          fetchProjectAffiliateRecordCapability(
            props.projectId,
            "payment",
            "original"
          ),
          fetchProjectUpstreamFundRecordCapability(props.projectId)
        ]);
      paymentCapability.value = paymentActions.availableActions;
      remittanceCapability.value = remittanceActions.availableActions;
      contracts.value = facts.contracts;
      settlements.value = facts.settlements;
      reference.value = options;
      syncRemittanceSelections();
      paymentRequestOptions.value = (options.affiliatePaymentRequests ?? []).filter(
        (request) => request.sourceType === "settlement"
      );
      syncDefaultBranch();
    } catch (loadError) {
      error.value = formatUnknownApiError(
        loadError,
        "施工企业付款参照资料读取失败"
      );
    } finally {
      loading.value = false;
    }
  },
  { immediate: true }
);

watch(
  () => downstreamForm.contractLedgerId,
  () => {
    const contract = selectedDownstreamContract.value;
    if (contract) downstreamForm.counterpartyName = contract.counterpartyName;
    if (
      downstreamForm.settlementLedgerId &&
      !confirmedSettlements.value.some(
        (settlement) => settlement.ledgerId === downstreamForm.settlementLedgerId
      )
    ) {
      downstreamForm.settlementLedgerId = "";
    }
  }
);
watch(
  () => remittanceForm.affiliateCompanyContractId,
  () => {
    syncRemittanceSelections();
  }
);

function handleEvidenceRemoved() {
  uploadedEvidenceFileId.value = "";
}

async function handleDownstreamEvidenceDirectUpload(file: File): Promise<JgFileUploadResult> {
  const projectId = props.projectId;
  evidenceUploading.value = true;
  error.value = "";
  try {
    const fileId = await uploadDownstreamEvidenceWithCapability(projectId, file);
    if (!props.modelValue || branch.value !== "downstream" || props.projectId !== projectId) {
      void discardUnlinkedPrivateFileWithCapability(fileId);
      throw new Error("当前登记窗口已切换，请重新上传");
    }
    uploadedEvidenceFileId.value = fileId;
    return {
      fileId,
      fileName: file.name,
      mimeType: file.type || undefined,
      sizeBytes: file.size
    };
  } finally {
    evidenceUploading.value = false;
  }
}

async function handleRemittanceEvidenceDirectUpload(file: File): Promise<JgFileUploadResult> {
  const projectId = props.projectId;
  evidenceUploading.value = true;
  error.value = "";
  try {
    const fileId = await uploadRemittanceEvidenceWithCapability(projectId, file);
    if (!props.modelValue || branch.value !== "remittance" || props.projectId !== projectId) {
      void discardUnlinkedPrivateFileWithCapability(fileId);
      throw new Error("当前登记窗口已切换，请重新上传");
    }
    uploadedEvidenceFileId.value = fileId;
    return {
      fileId,
      fileName: file.name,
      mimeType: file.type || undefined,
      sizeBytes: file.size
    };
  } finally {
    evidenceUploading.value = false;
  }
}

onBeforeUnmount(() => {
  discardUploadedEvidenceFile();
});

async function uploadDownstreamEvidenceWithCapability(
  projectId: string,
  file: File
) {
  const capability = await fetchProjectAffiliateRecordCapability(
    projectId,
    "payment",
    "original"
  );
  const allowed = capability.availableActions.includes(
    "record_affiliate_payment_fact"
  );
  if (!allowed) throw new Error("当前账号不能登记施工企业付下游");
  const uploaded = await uploadProjectAffiliatePaymentPrivateFile(
    projectId,
    file,
    file.name,
    crypto.randomUUID()
  );
  return uploaded.id;
}

async function recordDownstreamWithCapability(
  projectId: string,
  body: RecordProjectAffiliatePaymentFactPayload
) {
  const capability = await fetchProjectAffiliateRecordCapability(
    projectId,
    "payment",
    "original"
  );
  const allowed = capability.availableActions.includes(
    "record_affiliate_payment_fact"
  );
  if (!allowed) throw new Error("当前账号不能登记施工企业付下游");
  return recordProjectAffiliatePaymentFact(projectId, body);
}

async function uploadRemittanceEvidenceWithCapability(
  projectId: string,
  file: File
) {
  const capability = await fetchProjectUpstreamFundRecordCapability(projectId);
  const allowed = capability.availableActions.includes(
    "record_upstream_fund_fact"
  );
  if (!allowed) throw new Error("当前账号不能登记施工企业转我方到账");
  const uploaded = await uploadProjectUpstreamFundPrivateFile(
    projectId,
    file,
    file.name,
    crypto.randomUUID()
  );
  return uploaded.id;
}

async function recordRemittanceWithCapability(
  projectId: string,
  body: RecordProjectUpstreamFundFactPayload
) {
  const capability = await fetchProjectUpstreamFundRecordCapability(projectId);
  const allowed = capability.availableActions.includes(
    "record_upstream_fund_fact"
  );
  if (!allowed) throw new Error("当前账号不能登记施工企业转我方到账");
  return recordProjectUpstreamFundFact(projectId, body);
}

async function submit() {
  if (isAccountantReadonly.value) return;
  submitting.value = true;
  error.value = "";
  message.value = "";
  openingRequiredError.value = false;
  try {
    if (branch.value === "downstream") {
      if (!canRecordDownstream.value) {
        throw new Error("当前岗位不能登记施工企业付下游");
      }
      if (!downstreamForm.amountYuan.trim()) throw new Error("请填写付款金额");
      if (!downstreamForm.externalPaymentReference.trim()) {
        throw new Error("请填写外部付款唯一流水号，防止同一笔重复登记");
      }
      if (downstreamForm.basisType === "written" && !uploadedEvidenceFileId.value) {
        throw new Error("书面依据必须上传付款依据文件");
      }
      const evidenceFileId = uploadedEvidenceFileId.value || undefined;
      await recordDownstreamWithCapability(props.projectId, {
        contractLedgerId: downstreamForm.contractLedgerId,
        settlementLedgerId: downstreamForm.settlementLedgerId || undefined,
        counterpartyName: downstreamForm.counterpartyName,
        paidAt: downstreamForm.paidAt,
        amountCents: yuanTextToCentsText(downstreamForm.amountYuan),
        paymentKind: "normal",
        externalPaymentReference: downstreamForm.externalPaymentReference.trim(),
        paymentRequestId: downstreamForm.paymentRequestId || undefined,
        basisType: downstreamForm.basisType,
        evidenceFileId,
        description: downstreamForm.description || undefined,
        idempotencyKey: idempotencyKey.value
      });
      uploadedEvidenceFileId.value = "";
      stagedEvidenceFiles.value = [];
      idempotencyKey.value = crypto.randomUUID();
      message.value = "施工企业付下游已登记待独立确认；同一笔外部流水不能重复登记。";
    } else {
      if (!canRecordRemittance.value) {
        throw new Error("仅出纳或财务主管可核实办理施工企业转我方到账");
      }
      if (!remittanceForm.companyEntityId || !remittanceForm.affiliateCompanyContractId) {
        throw new Error("请选择我方合同");
      }
      if (!remittanceForm.amountYuan.trim()) throw new Error("请填写到账金额");
      if (!remittanceLinkage.canSubmit.value) {
        throw new Error(
          remittanceLinkage.blockingReason.value ||
            "请先核对收款公司资金账户期初及到账口径后再提交"
        );
      }
      const evidenceReference = remittanceForm.evidenceReference.trim();
      if (!evidenceReference) {
        throw new Error("请填写实际到账核对文字依据");
      }
      const password = remittanceForm.confirmationPassword;
      if (!password.trim()) {
        throw new Error("请输入当前登录密码以一步确认到账");
      }
      const evidenceFileId = uploadedEvidenceFileId.value || undefined;
      const treatment = remittanceForm.fundOpeningTreatment;
      const result = (await recordRemittanceWithCapability(props.projectId, {
        confirmedReceipt: true,
        confirmationPassword: password,
        factType: "affiliate_remittance_to_company",
        basisType: "written",
        occurredAt: remittanceForm.occurredAt,
        amountCents: yuanTextToCentsText(remittanceForm.amountYuan),
        counterpartyName: remittanceForm.counterpartyName,
        companyEntityId: remittanceForm.companyEntityId,
        affiliateCompanyContractId: remittanceForm.affiliateCompanyContractId,
        ...(remittanceForm.affiliateSettlementFactId
          ? { affiliateSettlementFactId: remittanceForm.affiliateSettlementFactId }
          : {}),
        ...(remittanceForm.invoiceRecordId
          ? { invoiceRecordId: remittanceForm.invoiceRecordId }
          : {}),
        evidenceReference,
        fundOpeningTreatment: treatment,
        ...(evidenceFileId ? { evidenceFileId } : {}),
        description: remittanceForm.description.trim() || undefined,
        idempotencyKey: idempotencyKey.value
      })) as { settlementCoverage?: { overpaidCents: string } | null };
      remittanceForm.confirmationPassword = "";
      remittanceForm.evidenceReference = "";
      remittanceForm.invoiceRecordId = "";
      remittanceForm.description = "";
      uploadedEvidenceFileId.value = "";
      stagedEvidenceFiles.value = [];
      idempotencyKey.value = crypto.randomUUID();
      await remittanceLinkage.refreshContext();
      const overpaid = result.settlementCoverage?.overpaidCents;
      const linkageSummary =
        treatment === "post_opening_add"
          ? "施工企业转我方已核实到账并一步生效，收款公司账户余额与项目资金池已同步增加"
          : "施工企业转我方历史到账已一步确认生效（已含当前核对余额，不重复加余额）";
      message.value =
        overpaid && overpaid !== "0"
          ? `${linkageSummary}；该结算已超付 ${formatYuan(overpaid)}，未改写真实金额。`
          : `${linkageSummary}。`;
    }
    emit("saved");
  } catch (submitError) {
    if (
      submitError instanceof CoreFlowApiError &&
      submitError.code === "FUND_ACCOUNT_OPENING_REQUIRED"
    ) {
      openingRequiredError.value = true;
      void remittanceLinkage.refreshContext();
    }
    error.value = formatUnknownApiError(submitError, "施工企业付款登记失败");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <t-dialog
    attach="body"
    v-model:visible="visible"
    width="760px"
    :confirm-btn="confirmButtonConfig"
    @confirm="submit"
  >
    <template #header>
      <span>登记施工企业付款</span>
      <JgBusinessHelp
        title="登记口径说明"
        text="按真实凭据登记施工企业已付：付下游与转我方都归入同一「施工企业已付金额」；转我方选定我方合同后自动关联最新累计结算（无结算也可按预收直接入账），由出纳或财务主管核实到账后密码二次确认一步生效并联动收款公司资金账户。"
      />
    </template>
    <div class="construction-payment-dialog">
      <t-alert
        v-if="isAccountantReadonly"
        theme="info"
        message="当前为会计只读查账视图：仅可查阅台账与明细，不能登记施工企业付下游或向我方转款。"
      />

      <t-radio-group
        v-if="!isAccountantReadonly && (canRecordDownstream || canRecordRemittance)"
        v-model="branch"
        variant="default-filled"
      >
        <t-radio-button
          v-if="canRecordDownstream"
          value="downstream"
        >
          付下游
        </t-radio-button>
        <t-radio-button
          v-if="canRecordRemittance"
          value="remittance"
        >
          转我方（核实到账一步确认）
        </t-radio-button>
      </t-radio-group>

      <div
        v-if="loading"
        class="construction-payment-dialog__hint"
      >
        正在读取合同、结算与付款申请参照资料
      </div>

      <template v-else-if="isAccountantReadonly || (!canRecordDownstream && !canRecordRemittance)">
        <t-alert
          theme="warning"
          message="当前账号在此项目下没有登记施工企业付款或转我方的写权限。"
        />
      </template>

      <form
        v-else-if="branch === 'downstream' && canRecordDownstream"
        class="construction-payment-dialog__form"
        @submit.prevent="submit"
      >
        <label>
          施工企业合同
          <t-select
            v-model="downstreamForm.contractLedgerId"
            placeholder="选择已确认施工企业合同"
            :options="confirmedContracts.map((contract) => ({
              label: `${contract.counterpartyName} · ${contract.externalContractReference}`,
              value: contract.id
            }))"
          />
        </label>
        <label>
          对应已确认结算
          <t-select
            v-model="downstreamForm.settlementLedgerId"
            placeholder="选择已确认结算（先有结算再付款）"
            :options="confirmedSettlements.map((settlement) => ({
              label: `${settlement.periodLabel} · ${formatYuan(settlement.amountCents)}`,
              value: settlement.ledgerId
            }))"
          />
        </label>
        <label>
          收款方
          <t-input
            v-model="downstreamForm.counterpartyName"
            maxlength="200"
            placeholder="选择合同后自动带出，须与合同相对方一致"
          />
        </label>
        <label>
          付款日期
          <t-date-picker
            v-model="downstreamForm.paidAt"
            value-type="YYYY-MM-DD"
            format="YYYY-MM-DD"
          />
        </label>
        <label>
          实际付款金额（元）
          <JgMoneyInput
            v-model="downstreamForm.amountYuan"
            unit="yuan"
            required
            placeholder="按真实凭据填写；超过结算金额时如实登记并提示超付"
          />
        </label>
        <label>
          外部付款唯一流水号
          <t-input
            v-model="downstreamForm.externalPaymentReference"
            maxlength="200"
            placeholder="同一笔付款不能换个单号重复登记"
          />
        </label>
        <label>
          系统付款申请（可选带出）
          <t-select
            v-model="downstreamForm.paymentRequestId"
            clearable
            placeholder="有已审批施工企业付款申请时选择"
            :options="paymentRequestOptions.map((request) => ({
              label: `${request.code} · 可付 ${formatYuan(request.remainingAmountCents)}`,
              value: request.id
            }))"
          />
        </label>
        <label>
          依据类型
          <t-radio-group v-model="downstreamForm.basisType">
            <t-radio value="written">书面凭据</t-radio>
            <t-radio value="oral">口头通知</t-radio>
          </t-radio-group>
        </label>
        <div class="construction-payment-dialog__upload">
          <span>付款依据文件</span>
          <JgFileUploader
            v-model="stagedEvidenceFiles"
            variant="compact"
            :max="1"
            accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
            :max-bytes="20 * 1024 * 1024"
            :disabled="submitting"
            :upload="handleDownstreamEvidenceDirectUpload"
            select-button-text="选择付款依据"
            hint="支持 PDF、图片、Excel、Word，支持拖拽或粘贴，选完即上传并可预览"
            preview-reason="施工企业付下游依据在线预览"
            download-reason="施工企业付下游依据下载"
            pdf-preview-mode="dialog"
            @remove="handleEvidenceRemoved"
          />
        </div>
        <label>
          说明
          <t-input
            v-model="downstreamForm.description"
            maxlength="500"
          />
        </label>
      </form>

      <form
        v-else-if="branch === 'remittance' && canRecordRemittance"
        class="construction-payment-dialog__remittance"
        @submit.prevent="submit"
      >
        <div class="construction-payment-dialog__form">
          <label>
            <span>
              我方合同
              <span
                class="jg-required-mark"
                aria-hidden="true"
              >*</span>
            </span>
            <t-select
              v-model="remittanceForm.affiliateCompanyContractId"
              placeholder="选择已确认对上合同"
              :options="remittanceContractOptions"
            />
          </label>
          <label>
            收款我方公司
            <t-input
              :model-value="selectedRemittanceContract?.companyEntityNameSnapshot ?? ''"
              disabled
              placeholder="选择我方合同后自动带出"
            />
          </label>
        </div>

        <div class="construction-payment-dialog__settlement-summary">
          <span class="construction-payment-dialog__settlement-label">对应累计结算（自动识别）</span>
          <strong class="construction-payment-dialog__settlement-value">
            {{ remittanceSettlementDisplayText }}
          </strong>
        </div>

        <div class="construction-payment-dialog__form">
          <label>
            <span>
              到账日期
              <span
                class="jg-required-mark"
                aria-hidden="true"
              >*</span>
            </span>
            <t-date-picker
              v-model="remittanceForm.occurredAt"
              value-type="YYYY-MM-DD"
              format="YYYY-MM-DD"
            />
          </label>
          <label>
            <span>
              实际到账金额（元）
              <span
                class="jg-required-mark"
                aria-hidden="true"
              >*</span>
            </span>
            <JgMoneyInput
              v-model="remittanceForm.amountYuan"
              unit="yuan"
              required
              placeholder="请输入实际到账金额"
            />
          </label>
        </div>

        <UpwardRemittanceFundLinkagePanel
          :company-entity-id="remittanceForm.companyEntityId"
          :loading="remittanceLinkage.loading.value"
          :load-error="remittanceLinkage.loadError.value"
          :context="remittanceLinkage.companyContext.value"
          :opening-treatment="remittanceForm.fundOpeningTreatment"
          :opening-treatment-options="remittanceLinkage.openingPolicy.openingTreatmentOptions.value"
          :post-opening-disabled-reason="remittanceLinkage.openingPolicy.postOpeningDisabledReason.value"
          :included-in-opening-disabled-reason="remittanceLinkage.openingPolicy.includedInOpeningDisabledReason.value"
          :same-day-reminder="remittanceLinkage.openingPolicy.sameDayReminder.value"
          :date-policy-error="remittanceLinkage.openingPolicy.datePolicyError.value"
          :evidence-reference="remittanceForm.evidenceReference"
          :confirmation-password="remittanceForm.confirmationPassword"
          :incoming-amount-yuan="remittanceForm.amountYuan"
          :show-password="true"
          :disabled="submitting"
          @update:opening-treatment="remittanceForm.fundOpeningTreatment = $event"
          @update:evidence-reference="remittanceForm.evidenceReference = $event"
          @update:confirmation-password="remittanceForm.confirmationPassword = $event"
        >
          <template #after-evidence>
            <div class="construction-payment-dialog__upload">
              <span>银行回单附件（PDF/图片，选填）</span>
              <JgFileUploader
                v-model="stagedEvidenceFiles"
                variant="compact"
                :max="1"
                accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
                :max-bytes="20 * 1024 * 1024"
                :disabled="submitting"
                :upload="handleRemittanceEvidenceDirectUpload"
                select-button-text="选择银行回单"
                hint="支持 PDF、图片、Excel、Word，支持拖拽或粘贴，选完即上传并可预览"
                preview-reason="施工企业回款回单在线预览"
                download-reason="施工企业回款回单下载"
                pdf-preview-mode="dialog"
                @remove="handleEvidenceRemoved"
              />
            </div>
          </template>
        </UpwardRemittanceFundLinkagePanel>

        <div class="construction-payment-dialog__optional">
          <t-button
            variant="text"
            size="small"
            @click="showOptionalRemittanceFields = !showOptionalRemittanceFields"
          >
            {{ showOptionalRemittanceFields ? "收起更多选填项（发票 / 说明）" : "展开更多选填项（发票 / 说明）" }}
          </t-button>
          <div
            v-if="showOptionalRemittanceFields"
            class="construction-payment-dialog__form"
          >
            <label>
              对应发票（选填）
              <t-select
                v-model="remittanceForm.invoiceRecordId"
                clearable
                :placeholder="
                  !remittanceForm.affiliateCompanyContractId
                    ? '请先选择我方合同'
                    : remittanceInvoices.length === 0
                      ? '该公司暂无可用有效发票（可不选）'
                      : '选填，选择我方开具给施工企业的有效发票'
                "
                :options="remittanceInvoiceOptions"
              />
            </label>
            <label>
              说明（选填）
              <t-input
                v-model="remittanceForm.description"
                maxlength="500"
                placeholder="选填，补充说明本次转款情况"
              />
            </label>
          </div>
        </div>

        <t-alert
          theme="info"
          message="转我方一步确认后同步增加收款公司资金余额与项目资金池（核对后实收），不确认项目收入；我方后续再付下游不计入施工企业直接已付。"
        />
      </form>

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
        v-if="openingRequiredError"
        class="construction-payment-dialog__shortcut"
      >
        <JgBusinessRecordLink
          :new-tab="true"
          :to="{ path: '/资金账户', query: { tab: 'company', ...(remittanceForm.companyEntityId ? { account: `company:${remittanceForm.companyEntityId}` } : {}) } }"
          appearance="button-outline"
          size="small"
          label="去「资金账户 → 各公司资金」登记期初"
        />
      </div>
    </div>
  </t-dialog>
</template>

<style scoped>
.construction-payment-dialog {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-lg);
}
.construction-payment-dialog__remittance {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
}
.construction-payment-dialog__hint {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.construction-payment-dialog__form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md) var(--jg-space-lg);
}
.construction-payment-dialog__form label,
.construction-payment-dialog__full-field {
  display: grid;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.construction-payment-dialog__upload {
  display: grid;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  min-width: 0;
}
.construction-payment-dialog__settlement-summary {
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
}
.construction-payment-dialog__settlement-label {
  color: var(--jg-color-text-secondary);
}
.construction-payment-dialog__settlement-value {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}
.construction-payment-dialog__optional {
  display: grid;
  gap: var(--jg-space-sm);
  justify-items: start;
}
.construction-payment-dialog__optional > .construction-payment-dialog__form {
  width: 100%;
}
.construction-payment-dialog__shortcut {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}
@media (max-width: 767px) {
  .construction-payment-dialog__form {
    grid-template-columns: 1fr;
  }
  .construction-payment-dialog :deep(.t-radio-group--filled) {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    width: 100%;
    gap: var(--jg-space-xs);
  }
  .construction-payment-dialog :deep(.t-radio-group--filled .t-radio-group__bg-block) {
    display: none;
  }
  .construction-payment-dialog :deep(.t-radio-group--filled .t-radio-button) {
    width: 100%;
    height: auto;
    min-height: var(--jg-layout-control-min-height);
    padding-block: var(--jg-space-xs);
    white-space: normal;
    text-align: center;
  }
  .construction-payment-dialog :deep(.t-radio-group--filled .t-radio-button::before) {
    display: none;
  }
  .construction-payment-dialog :deep(.t-radio-group--filled .t-radio-button.t-is-checked) {
    background: var(--jg-color-bg-surface);
    border-radius: var(--jg-radius-control);
    color: var(--jg-color-text-primary);
  }
}
</style>
