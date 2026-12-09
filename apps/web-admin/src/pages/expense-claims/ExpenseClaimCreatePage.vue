<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { onBeforeRouteLeave, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { chinaDateOnly, normalizeBusinessAmount, sumBusinessAmounts } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { formatUnknownApiError } from "../../api/error-message";
import { localBusinessForm } from "../../lib/local-business-form";
import {
  createExpenseClaim,
  fetchExpenseClaimCreateOptions,
  fetchExpenseClaimExpenseCategories,
  fetchExpenseClaimSelectableProcurements,
  fetchExpenseClaimSelectablePurchaseBatches,
  type CreateExpenseClaimPayload,
  type ExpenseClaimCreateOptions,
  type ExpenseCategoryOption,
  type ExpensePaymentSubjectKind,
  type SelectableAdvanceProcurement,
  type SelectablePurchaseBatch
} from "../../api/expense-claim.api";
import { centsTextToYuanText, yuanTextToCentsText } from "../../lib/money";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import { parseExpenseAmountYuan, validateExpenseQuantity } from "./expense-claim-money";
import ExpenseClaimLineEditor, { type ExpenseClaimLineDraft } from "./components/ExpenseClaimLineEditor.vue";
import ExpenseClaimApplicationFields from "./components/ExpenseClaimApplicationFields.vue";
import ExpenseClaimPayeeFields from "./components/ExpenseClaimPayeeFields.vue";

type ApplicantMode = "self" | "system_user" | "no_account";
type ClaimType = CreateExpenseClaimPayload["claimType"];
type IncidentalExpenseCategory = NonNullable<CreateExpenseClaimPayload["incidentalExpenseCategory"]>;

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const workbenchPath = "/费用与报销工作台";

const options = ref<ExpenseClaimCreateOptions | null>(null);
const loadingOptions = ref(false);
const saving = ref(false);
const error = ref("");
const step = ref(0);
const leaveConfirmVisible = ref(false);
const pendingLeaveTarget = ref<RouteLocationRaw | null>(null);
let bypassLeaveGuard = false;
let initialFormDigest = "";

function emptyLine(): ExpenseClaimLineDraft {
  return {
    expenseCategory: "",
    occurredOn: chinaDateOnly(new Date()),
    purpose: "",
    quantity: "",
    receiptCount: "0",
    amountYuan: "",
    evidenceType: "invoice",
    noEvidenceReason: "",
    remark: ""
  };
}

const form = reactive({
  claimType: "reimbursement" as ClaimType,
  loanFundingChannel: "company" as "public_cash" | "company",
  loanExpectedClearanceOn: "",
  actualPurchaseBatchId: "",
  linkedProcurementKey: "",
  incidentalExpenseCategory: "" as IncidentalExpenseCategory | "",
  paymentSubjectChoice: "",
  companyEntityId: "",
  projectId: "",
  applicantMode: "self" as ApplicantMode,
  applicantUserId: "",
  applicantName: "",
  applicantPhone: "",
  reason: "",
  requestedAmountYuan: "",
  paymentMethod: "bank_transfer",
  payeeName: "",
  payeeAccountName: "",
  payeeBankName: "",
  payeeBankAccount: "",
  lines: [emptyLine()] as ExpenseClaimLineDraft[]
});

const stepLabels = computed(() =>
  form.claimType === "loan"
    ? ["业务与身份", "借款事由与金额", "收款信息", "复核保存"]
    : ["业务与身份", "费用明细", "收款信息", "复核保存"]
);
const recoveryMessage = ref("");
const submissionUncertain = ref(false);
let recovery: ReturnType<typeof localBusinessForm<{ form: typeof form; step: number; submissionUncertain: boolean }>> | undefined;
let recoveryReady = false;
let creationRequestStarted = false;
let recoveryOwner = "";
let optionsLoadGeneration = 0;

function formDigest() {
  return JSON.stringify(form);
}

const hasUnsavedChanges = computed(() => {
  if (!options.value || !initialFormDigest) return false;
  return formDigest() !== initialFormDigest;
});

function persistRecovery() {
  if (!recoveryReady || !recovery) return false;
  try {
    recovery.save({ form: JSON.parse(JSON.stringify(form)), step: step.value, submissionUncertain: submissionUncertain.value });
    recoveryMessage.value = "填写已按当前账号保留在本机，尚未提交审批。";
    return true;
  } catch {
    recoveryMessage.value = "本机暂存未成功，请保留当前页面并检查浏览器存储或其他已打开页面。";
    return false;
  }
}

watch([form, step], persistRecovery, { deep: true, flush: "sync" });

const applicationFields = computed({
  get: () => ({ reason: form.reason, requestedAmountYuan: form.requestedAmountYuan }),
  set: (value: { reason: string; requestedAmountYuan: string }) => {
    form.reason = value.reason;
    form.requestedAmountYuan = value.requestedAmountYuan;
  }
});

const companyOptions = computed(() => options.value?.companyEntities.map((item) => ({ label: item.name, value: item.id })) ?? []);
const paymentSubjectOptions = computed(() => {
  const companies = companyOptions.value.map((item) => ({ label: item.label, value: `company:${item.value}` }));
  if (form.projectId) {
    return [
      { label: "公共现金（现金账户）", value: "public_cash" },
      { label: "待付款时确定", value: "pending" },
      ...companies
    ];
  }
  return [
    ...companies,
    { label: "公共现金（现金账户）", value: "public_cash" }
  ];
});
const resolvedPaymentSubject = computed<{ kind: ExpensePaymentSubjectKind | null; companyEntityId: string | null }>(() => {
  if (form.paymentSubjectChoice === "public_cash") return { kind: "public_cash", companyEntityId: null };
  if (form.paymentSubjectChoice === "pending") return { kind: "pending", companyEntityId: null };
  if (form.paymentSubjectChoice.startsWith("company:")) {
    const id = form.paymentSubjectChoice.slice("company:".length);
    return id ? { kind: "company", companyEntityId: id } : { kind: null, companyEntityId: null };
  }
  return { kind: null, companyEntityId: null };
});
watch(
  () => form.paymentSubjectChoice,
  () => {
    form.companyEntityId = resolvedPaymentSubject.value.companyEntityId ?? "";
  }
);
watch(
  () => form.projectId,
  (projectId) => {
    if (!projectId && form.paymentSubjectChoice === "pending") {
      form.paymentSubjectChoice = options.value?.companyEntities[0]?.id
        ? `company:${options.value.companyEntities[0].id}`
        : "public_cash";
    }
  }
);
const incidentalExpenseCategoryOptions = computed(() => options.value?.entryDefinition.fields.find((field) => field.key === "incidentalExpenseCategory")?.options ?? []);

const expenseCategoryOptions = ref<ExpenseCategoryOption[]>(options.value?.expenseCategories ?? []);
const categoryLoadGeneration = ref(0);
const selectableBatches = ref<SelectablePurchaseBatch[]>([]);
const selectableBatchLoading = ref(false);
const selectableBatchMessage = ref("");
const selectableProcurements = ref<SelectableAdvanceProcurement[]>([]);
let batchLoadGeneration = 0;

function procurementOptionKey(item: Pick<SelectableAdvanceProcurement, "kind" | "id">) {
  return `${item.kind}:${item.id}`;
}

const linkedProcurementOptions = computed(() =>
  selectableProcurements.value.map((item) => ({
    label: `${item.kind === "general" ? "综合采购" : "零星材料"} · ${item.code} · ${item.projectName} · ${item.reason}`,
    value: procurementOptionKey(item)
  }))
);
const selectedProcurement = computed(
  () =>
    selectableProcurements.value.find(
      (item) => procurementOptionKey(item) === form.linkedProcurementKey
    ) ?? null
);
const selectedPurchaseBatch = computed(() => selectableBatches.value.find((batch) => batch.batchId === form.actualPurchaseBatchId) ?? null);
const lockedToSelfApplicant = computed(() =>
  Boolean(form.claimType === "reimbursement" && (form.actualPurchaseBatchId || form.linkedProcurementKey))
);

const payeeFields = computed({
  get: () => ({ payeeName: form.payeeName, payeeAccountName: form.payeeAccountName, payeeBankName: form.payeeBankName, payeeBankAccount: form.payeeBankAccount }),
  set: (value) => {
    form.payeeName = value.payeeName;
    form.payeeAccountName = value.payeeAccountName;
    form.payeeBankName = value.payeeBankName;
    form.payeeBankAccount = value.payeeBankAccount;
  }
});

const isSelfApplicant = computed(() => form.applicantMode === "self"
  || (form.applicantMode === "system_user" && form.applicantUserId === options.value?.selfApplicantUserId));
const availableProjects = computed(() => options.value?.projects.filter((project) =>
  !isSelfApplicant.value || options.value?.selfProjectIds.includes(project.id)
) ?? []);
const projectOptions = computed(() => [
  ...(form.claimType === "reimbursement"
    ? [{ label: "非项目报销（公司日常）", value: "" }]
    : form.claimType === "loan"
      ? [{ label: "无项目（公司日常，免项目经理审批）", value: "" }]
      : []),
  ...availableProjects.value.map((item) => ({ label: `${item.code} · ${item.name}`, value: item.id }))
]);
const applicantOptions = computed(() => options.value?.applicantUsers.map((item) => ({ label: item.name, value: item.id })) ?? []);
const payeeNameError = computed(() => incidentalPayeeError() && error.value === incidentalPayeeError() ? error.value : "");
const reimbursementDefinition = computed(() => options.value?.reimbursementEntryDefinition ?? options.value?.entryDefinition);
const lineTotalYuan = computed(() => {
  try {
    return sumBusinessAmounts(form.lines.map((line) => normalizeBusinessAmount(line.amountYuan.trim())));
  } catch {
    return null;
  }
});

const applicantSummaryText = computed(() => {
  if (form.applicantMode === "no_account") {
    const name = form.applicantName.trim() || "未填写";
    const phone = form.applicantPhone.trim();
    return phone ? `${name}（${phone}，外部/无账号）` : `${name}（外部/无账号）`;
  }
  const matched = options.value?.applicantUsers.find((item) => item.id === form.applicantUserId);
  if (form.applicantMode === "self") return `${matched?.name ?? auth.user?.name ?? "本人"}（本人）`;
  return matched ? `${matched.name}（系统同事）` : "未选择";
});

const selectedPaymentSubjectLabel = computed(() => {
  if (form.paymentSubjectChoice === "public_cash") return "公共现金（现金账户）";
  if (form.paymentSubjectChoice === "pending") return "待付款时确定";
  const companyId = resolvedPaymentSubject.value.companyEntityId;
  return options.value?.companyEntities.find((item) => item.id === companyId)?.name ?? "未选择";
});
const selectedCostBearingLabel = computed(() =>
  form.projectId ? "归属本项目" : selectedPaymentSubjectLabel.value
);
const selectedProjectLabel = computed(() => {
  if (!form.projectId) return form.claimType === "loan" ? "无项目（免项目经理审批）" : "非项目报销（公司日常）";
  const matched = options.value?.projects.find((item) => item.id === form.projectId);
  return matched ? `${matched.code} · ${matched.name}` : "未选择";
});
const loanFundingChannelLabel = computed(() =>
  form.loanFundingChannel === "public_cash" ? "现金（综合部主管现金放款）" : "公司（财务/出纳公司放款）"
);

function resetForm() {
  step.value = 0;
  error.value = "";
  form.claimType = "reimbursement";
  form.loanFundingChannel = "company";
  form.loanExpectedClearanceOn = "";
  form.actualPurchaseBatchId = "";
  form.linkedProcurementKey = "";
  form.incidentalExpenseCategory = "";
  const firstCompanyId = options.value?.companyEntities[0]?.id ?? "";
  form.companyEntityId = firstCompanyId;
  form.paymentSubjectChoice = firstCompanyId ? `company:${firstCompanyId}` : "public_cash";
  form.projectId = "";
  form.applicantMode = "self";
  form.applicantUserId = options.value?.selfApplicantUserId ?? "";
  form.applicantName = "";
  form.applicantPhone = "";
  form.reason = "";
  form.requestedAmountYuan = "";
  form.paymentMethod = "bank_transfer";
  form.payeeName = "";
  form.payeeAccountName = "";
  form.payeeBankName = "";
  form.payeeBankAccount = "";
  form.lines = [emptyLine()];
}

async function loadOptions() {
  const generation = ++optionsLoadGeneration;
  const owner = auth.user?.id ?? "";
  recoveryReady = false;
  recovery = undefined;
  recoveryOwner = owner;
  loadingOptions.value = true;
  error.value = "";
  try {
    const loaded = await fetchExpenseClaimCreateOptions();
    if (generation !== optionsLoadGeneration || auth.user?.id !== owner) return;
    options.value = loaded;
    expenseCategoryOptions.value = loaded.expenseCategories ?? [];
    resetForm();
    const queryProjectId = typeof route.query.projectId === "string" ? route.query.projectId.trim() : "";
    const queryBatchId = typeof route.query.batchId === "string" ? route.query.batchId.trim() : "";
    const queryGeneralProcurementId =
      typeof route.query.generalProcurementId === "string" ? route.query.generalProcurementId.trim() : "";
    const querySpotProcurementId =
      typeof route.query.spotProcurementId === "string" ? route.query.spotProcurementId.trim() : "";
    const launchedFromProcurement = Boolean(queryGeneralProcurementId || querySpotProcurementId || queryBatchId);
    if (queryProjectId && loaded.projects.some((project) => project.id === queryProjectId)) {
      form.projectId = queryProjectId;
      form.paymentSubjectChoice = "pending";
    }
    recoveryMessage.value = "";
    submissionUncertain.value = false;
    if (owner && !launchedFromProcurement) {
      recovery = localBusinessForm(localStorage, owner, "expense-create");
      try {
        const saved = queryBatchId ? null : recovery.restore();
        if (saved) {
          const restored = saved.form as Record<string, unknown>;
          delete restored.factWitnessUserId;
          delete restored.costBearingCompany;
          Object.assign(form, restored);
          if (!form.paymentSubjectChoice) {
            form.paymentSubjectChoice = form.companyEntityId ? `company:${form.companyEntityId}` : "public_cash";
          }
          if (!form.projectId && form.paymentSubjectChoice === "pending") {
            form.paymentSubjectChoice = options.value?.companyEntities[0]?.id
              ? `company:${options.value.companyEntities[0].id}`
              : "public_cash";
          }
          step.value = saved.step;
          submissionUncertain.value = saved.submissionUncertain;
          recoveryMessage.value = "已恢复本机填写，请核对项目、人员与金额后继续。";
        }
      } catch {
        recoveryMessage.value = "无法读取本机暂存，请保留原页面并检查浏览器存储。";
      }
    }
    await loadSelectableProcurements();
    if (queryGeneralProcurementId) {
      const targetKey = `general:${queryGeneralProcurementId}`;
      if (selectableProcurements.value.some((item) => procurementOptionKey(item) === targetKey)) {
        form.linkedProcurementKey = targetKey;
      }
    } else if (querySpotProcurementId) {
      const targetKey = `spot_material:${querySpotProcurementId}`;
      if (selectableProcurements.value.some((item) => procurementOptionKey(item) === targetKey)) {
        form.linkedProcurementKey = targetKey;
      }
    } else if (queryBatchId) {
      await loadSelectableBatches();
      if (selectableBatches.value.some((batch) => batch.batchId === queryBatchId)) {
        form.actualPurchaseBatchId = queryBatchId;
      }
    }
    initialFormDigest = formDigest();
    recoveryReady = true;
  } catch (requestError) {
    if (generation === optionsLoadGeneration) error.value = formatUnknownApiError(requestError, "读取费用创建选项失败");
  } finally {
    if (generation === optionsLoadGeneration) loadingOptions.value = false;
  }
}

watch(() => auth.user?.id, () => { void loadOptions(); });
watch(() => form.claimType, (claimType) => {
  if (claimType !== "reimbursement") {
    form.actualPurchaseBatchId = "";
    form.linkedProcurementKey = "";
  }
  if (claimType === "loan" && form.applicantMode === "no_account") {
    form.applicantMode = "self";
    form.applicantUserId = options.value?.selfApplicantUserId ?? "";
  }
  if (claimType === "incidental_expense" && !form.projectId && availableProjects.value.length === 1) {
    form.projectId = availableProjects.value[0].id;
  }
  if (claimType === "loan") {
    form.paymentMethod = form.loanFundingChannel === "public_cash" ? "cash" : "bank_transfer";
  }
  void loadSelectableProcurements();
});
watch(() => form.loanFundingChannel, (channel) => {
  if (form.claimType === "loan") {
    form.paymentMethod = channel === "public_cash" ? "cash" : "bank_transfer";
  }
});
watch(() => form.companyEntityId, () => {
  void loadExpenseCategories();
});
watch(() => form.projectId, () => {
  form.actualPurchaseBatchId = "";
  const current = selectedProcurement.value;
  if (current && (current.projectId ?? "") !== form.projectId) {
    form.linkedProcurementKey = "";
  }
  void loadSelectableProcurements();
});
watch(() => form.linkedProcurementKey, (key) => {
  const item = selectableProcurements.value.find((candidate) => procurementOptionKey(candidate) === key);
  if (!item) return;
  form.claimType = "reimbursement";
  form.actualPurchaseBatchId = "";
  form.applicantMode = "self";
  form.applicantUserId = options.value?.selfApplicantUserId ?? "";
  if ((item.projectId ?? "") !== form.projectId) {
    form.projectId = item.projectId ?? "";
  }
  if (!form.reason.trim()) {
    form.reason = `${item.code} 员工垫付报销：${item.reason}`;
  }
  if (item.categoryLabel) {
    form.lines = form.lines.map((line) => ({
      ...line,
      expenseCategory: line.expenseCategory || item.categoryLabel,
      purpose: line.purpose || item.reason
    }));
  }
  error.value = "";
});
watch(() => form.actualPurchaseBatchId, (batchId) => {
  const batch = selectableBatches.value.find((item) => item.batchId === batchId);
  if (!batch) return;
  form.claimType = "reimbursement";
  form.linkedProcurementKey = "";
  form.applicantMode = "self";
  form.applicantUserId = options.value?.selfApplicantUserId ?? "";
  const category = batch.categoryLabel;
  if (category) form.lines = form.lines.map((line) => ({ ...line, expenseCategory: category }));
  error.value = "";
});

async function loadSelectableProcurements() {
  const generation = ++batchLoadGeneration;
  selectableBatchMessage.value = "";
  if (form.claimType !== "reimbursement") {
    selectableProcurements.value = [];
    return;
  }
  selectableBatchLoading.value = true;
  try {
    const loaded = await fetchExpenseClaimSelectableProcurements({
      ...(form.projectId ? { projectId: form.projectId } : {})
    });
    if (generation !== batchLoadGeneration) return;
    selectableProcurements.value = loaded.items;
    if (!loaded.items.length) {
      selectableBatchMessage.value = "当前范围下没有审批通过待办理的采购申请，可直接按普通报销填写。";
    }
  } catch {
    if (generation === batchLoadGeneration) {
      selectableProcurements.value = [];
      selectableBatchMessage.value = "暂无法读取可关联的原采购单，可稍后重试或直接按普通报销填写。";
    }
  } finally {
    if (generation === batchLoadGeneration) selectableBatchLoading.value = false;
  }
}

async function loadExpenseCategories() {
  const companyId = form.companyEntityId;
  const generation = ++categoryLoadGeneration.value;
  if (!companyId) {
    expenseCategoryOptions.value = options.value?.expenseCategories ?? [];
    return;
  }
  try {
    const loaded = await fetchExpenseClaimExpenseCategories(companyId);
    if (generation === categoryLoadGeneration.value) expenseCategoryOptions.value = loaded.categories;
  } catch {
    if (generation === categoryLoadGeneration.value) expenseCategoryOptions.value = options.value?.expenseCategories ?? [];
  }
}

async function loadSelectableBatches() {
  const generation = ++batchLoadGeneration;
  selectableBatchMessage.value = "";
  if ((!form.companyEntityId && !form.projectId) || form.claimType !== "reimbursement") {
    selectableBatches.value = [];
    return;
  }
  selectableBatchLoading.value = true;
  try {
    const loaded = await fetchExpenseClaimSelectablePurchaseBatches({
      ...(form.companyEntityId ? { companyEntityId: form.companyEntityId } : {}),
      ...(form.projectId ? { projectId: form.projectId } : {})
    });
    if (generation !== batchLoadGeneration) return;
    selectableBatches.value = loaded.batches;
    if (!loaded.batches.length) selectableBatchMessage.value = "当前范围下没有仍可占用的实际采购批次，可直接按无采购报销填写。";
  } catch {
    if (generation === batchLoadGeneration) {
      selectableBatches.value = [];
      selectableBatchMessage.value = "暂无法读取可垫付报销的实际采购批次，可稍后重试或直接按无采购报销填写。";
    }
  } finally {
    if (generation === batchLoadGeneration) selectableBatchLoading.value = false;
  }
}

function addLineWithCategory(name: string) {
  form.lines = [...form.lines, { ...emptyLine(), expenseCategory: name }];
}

watch(() => form.applicantMode, (mode) => {
  if (mode === "self") form.applicantUserId = options.value?.selfApplicantUserId ?? "";
});
watch(availableProjects, (projects) => {
  if (form.projectId && !projects.some((project) => project.id === form.projectId)) form.projectId = "";
});

function incidentalPayeeError(): string {
  return form.claimType === "incidental_expense" && !form.payeeName.trim() ? "零星费用收款对象必填" : "";
}

function validateStep(currentStep: number): string {
  if (currentStep === 0) {
    if (form.claimType === "loan" && form.loanFundingChannel !== "public_cash" && form.loanFundingChannel !== "company") {
      return "请选择放款渠道（现金或公司）";
    }
    if (form.claimType === "incidental_expense" && !form.projectId) return "零星费用申请必须选择项目";
    if (form.claimType === "incidental_expense" && !form.incidentalExpenseCategory) return "请选择零星费用分类";
    if (form.claimType !== "loan" && !resolvedPaymentSubject.value.kind) {
      return form.projectId ? "请选择拟付款主体" : "请选择承担与付款主体";
    }
    if (form.claimType !== "loan" && !form.projectId && resolvedPaymentSubject.value.kind === "pending") {
      return "非项目报销（公司日常）请明确主体公司或公共现金";
    }
    if (lockedToSelfApplicant.value && !isSelfApplicant.value) return "原采购批次垫付报销仅限垫付人本人发起";
    if (form.claimType === "loan" && form.applicantMode === "no_account") return "暂支备用金的借款人须选择系统内在职员工";
    if (form.applicantMode === "no_account" && !form.applicantName.trim()) return "请填写报销人姓名";
    if (form.applicantMode !== "no_account" && !form.applicantUserId) return "请选择报销人或借款人";
  }
  if (currentStep === 1 && form.claimType === "reimbursement") {
    if (!form.reason.trim()) return "请填写事由";
    if (!form.requestedAmountYuan.trim()) return "请填写申请金额";
    try {
      const requested = parseExpenseAmountYuan(form.requestedAmountYuan, "申请金额");
      for (const [index, line] of form.lines.entries()) {
        if (!line.expenseCategory.trim() || !line.occurredOn || !line.purpose.trim()) return "请补全每一行费用类别、发生日期和用途";
        if (!/^\d+$/.test(line.receiptCount) || Number(line.receiptCount) > 10000) return "单据张数必须是 0 到 10000 的整数";
        validateExpenseQuantity(line.quantity, `第 ${index + 1} 行`);
        parseExpenseAmountYuan(line.amountYuan, `第 ${index + 1} 行费用金额`);
        if (line.evidenceType === "none" && !line.noEvidenceReason.trim()) return "无凭证费用必须填写原因";
      }
      if (lineTotalYuan.value !== requested) return "费用明细合计必须等于申请金额";
    } catch (validationError) {
      return (validationError as Error).message;
    }
  }
  if (currentStep === 1 && form.claimType === "loan") {
    if (!form.reason.trim()) return "请填写借款事由";
    if (!form.requestedAmountYuan.trim()) return "请填写借款金额";
    try {
      if (BigInt(yuanTextToCentsText(form.requestedAmountYuan.trim())) <= 0n) return "借款金额必须大于 0";
    } catch {
      return "金额必须是非负数字，最多保留两位小数";
    }
  }
  if (currentStep === 2) {
    if (incidentalPayeeError()) return incidentalPayeeError();
    if (!form.reason.trim()) return "请填写事由";
    if (form.claimType !== "reimbursement") {
      try {
        if (BigInt(yuanTextToCentsText(form.requestedAmountYuan.trim())) <= 0n) return "申请金额必须大于 0";
      } catch {
        return "金额必须是非负数字，最多保留两位小数";
      }
    }
  }
  return "";
}

function next() {
  error.value = validateStep(step.value);
  if (!error.value) step.value += 1;
}

function previous() {
  error.value = "";
  step.value -= 1;
}

function payload(): CreateExpenseClaimPayload {
  const subject = resolvedPaymentSubject.value;
  const base: Omit<CreateExpenseClaimPayload, "requestedAmountCents" | "requestedAmountYuan" | "lines"> = {
    claimType: form.claimType,
    ...(form.claimType === "loan" ? { loanFundingChannel: form.loanFundingChannel } : {}),
    ...(form.claimType === "loan" && form.loanExpectedClearanceOn ? { loanExpectedClearanceOn: form.loanExpectedClearanceOn } : {}),
    actualPurchaseBatchId: form.claimType === "reimbursement" && form.actualPurchaseBatchId ? form.actualPurchaseBatchId : undefined,
    generalProcurementId:
      form.claimType === "reimbursement" && selectedProcurement.value?.kind === "general"
        ? selectedProcurement.value.id
        : undefined,
    spotProcurementId:
      form.claimType === "reimbursement" && selectedProcurement.value?.kind === "spot_material"
        ? selectedProcurement.value.id
        : undefined,
    incidentalExpenseCategory: form.claimType === "incidental_expense" && form.incidentalExpenseCategory ? form.incidentalExpenseCategory : undefined,
    ...(form.claimType !== "loan"
      ? {
          paymentSubjectKind: subject.kind ?? "company",
          companyEntityId: subject.kind === "company" ? subject.companyEntityId : null,
          ...(form.projectId ? { costBearingCompanyEntityId: null } : {})
        }
      : {}),
    projectId: form.projectId || undefined,
    applicantUserId: form.applicantMode === "no_account" ? undefined : form.applicantMode === "self" ? options.value?.selfApplicantUserId : form.applicantUserId,
    applicantName: form.applicantMode === "no_account" ? form.applicantName.trim() : undefined,
    applicantPhone: form.applicantMode === "no_account" ? (form.applicantPhone.trim() || undefined) : undefined,
    reason: form.reason.trim(),
    paymentMethod: form.paymentMethod || undefined,
    payeeName: form.payeeName.trim() || undefined,
    payeeAccountName: form.payeeAccountName.trim() || undefined,
    payeeBankName: form.payeeBankName.trim() || undefined,
    payeeBankAccount: form.payeeBankAccount.trim() || undefined
  };
  if (form.claimType !== "reimbursement") {
    return { ...base, requestedAmountCents: yuanTextToCentsText(form.requestedAmountYuan.trim()) };
  }
  return {
    ...base,
    requestedAmountYuan: parseExpenseAmountYuan(form.requestedAmountYuan, "申请金额"),
    lines: form.lines.map((line, index) => ({
      expenseCategory: line.expenseCategory.trim(),
      occurredOn: line.occurredOn,
      purpose: line.purpose.trim(),
      quantity: line.quantity.trim() || undefined,
      receiptCount: Number(line.receiptCount),
      amountYuan: parseExpenseAmountYuan(line.amountYuan, `第 ${index + 1} 行费用金额`),
      evidenceType: line.evidenceType,
      noEvidenceReason: line.evidenceType === "none" ? line.noEvidenceReason.trim() : undefined,
      remark: line.remark.trim() || undefined
    }))
  };
}

async function save() {
  if (submissionUncertain.value) {
    error.value = "上次保存的结果尚未确认，请先返回“费用与报销工作台”的“我的草稿”核对，避免重复创建。";
    return;
  }
  if (saving.value) return;
  const amountStep = form.claimType === "reimbursement" ? 1 : 2;
  error.value = validateStep(amountStep);
  if (error.value) {
    step.value = amountStep;
    return;
  }
  saving.value = true;
  creationRequestStarted = false;
  try {
    const current = recovery;
    if (!current) throw new Error("本机草稿尚未就绪，请保留填写并重新登录后再试。");
    const claim = await current.submit(async () => {
      submissionUncertain.value = true;
      if (!persistRecovery()) {
        submissionUncertain.value = false;
        throw new Error("本机暂存失败，本次尚未提交。请保留当前页面并检查浏览器存储。");
      }
      const result = await createExpenseClaimWithCapability(payload());
      recoveryReady = false;
      try {
        current.complete({ form: JSON.parse(JSON.stringify(form)), step: step.value, submissionUncertain: false });
      } catch {
        /* The server has confirmed the result; do not replay. */
      }
      return result;
    });
    bypassLeaveGuard = true;
    await router.replace(`/费用与报销/${encodeURIComponent(claim.id)}`);
  } catch (requestError) {
    const status = (requestError as { status?: number }).status;
    if (!creationRequestStarted || (status && status >= 400 && status < 500)) {
      submissionUncertain.value = false;
      persistRecovery();
    }
    error.value = formatUnknownApiError(requestError, "创建费用申请失败");
  } finally {
    saving.value = false;
  }
}

async function createExpenseClaimWithCapability(
  body: Parameters<typeof createExpenseClaim>[0]
) {
  const capability = await fetchExpenseClaimCreateOptions();
  const operationAllowed = capability.availableActions.includes("create_expense_claim");
  if (!operationAllowed) throw new Error("当前用户不能新建费用申请");
  const currentUser = auth.user;
  if (!currentUser) throw new Error("请重新登录后核对填写。");
  const ownerMatches = currentUser.id === recoveryOwner;
  if (!ownerMatches) throw new Error("登录状态已变化，本次未提交，请重新打开填写页面。");
  creationRequestStarted = true;
  return createExpenseClaim(body);
}

function finishRecovery() {
  try {
    recovery?.complete({ form: JSON.parse(JSON.stringify(form)), step: step.value, submissionUncertain: true });
    recoveryReady = false;
    bypassLeaveGuard = true;
    void router.push(workbenchPath);
  } catch {
    error.value = "本机状态尚未保存，请保留当前页面。";
  }
}

function requestBack() {
  void router.push(workbenchPath);
}

function confirmLeavePage() {
  const target = pendingLeaveTarget.value ?? workbenchPath;
  leaveConfirmVisible.value = false;
  pendingLeaveTarget.value = null;
  bypassLeaveGuard = true;
  void router.push(target);
}

function cancelLeavePage() {
  leaveConfirmVisible.value = false;
  pendingLeaveTarget.value = null;
}

onBeforeRouteLeave((to) => {
  if (bypassLeaveGuard) return true;
  if (saving.value) return false;
  if (!hasUnsavedChanges.value) return true;
  pendingLeaveTarget.value = to.fullPath;
  leaveConfirmVisible.value = true;
  return false;
});

function handleBeforeUnload(event: BeforeUnloadEvent) {
  if (!saving.value && !hasUnsavedChanges.value) return;
  event.preventDefault();
  event.returnValue = "";
}

onMounted(() => {
  window.addEventListener("beforeunload", handleBeforeUnload);
  void loadOptions();
});

onBeforeUnmount(() => {
  optionsLoadGeneration += 1;
  window.removeEventListener("beforeunload", handleBeforeUnload);
});
</script>

<template>
  <JgActionPageShell
    title="新建费用申请"
    subtitle="首次成功保存后分配正式日流水编号；历史项目支出不在此迁移或改写。"
    back-label="返回费用与报销工作台"
    :busy="saving"
    :wide="step === 1"
    @back="requestBack"
  >
    <section
      class="expense-claim-create jg-surface-panel"
      :inert="saving || undefined"
    >
      <p
        v-if="recoveryMessage"
        class="recovery-message"
        role="status"
      >
        {{ recoveryMessage }}
      </p>
      <t-alert
        v-if="submissionUncertain && !saving"
        theme="warning"
        message="上次保存结果待核对。请先返回工作台，在“我的草稿”查找这次申请，确认前不要重复创建。"
      />
      <t-popconfirm
        v-if="submissionUncertain && !saving"
        content="确认已核对系统中的草稿？结束本次填写不会撤回或删除系统记录；下一份申请需要重新填写。"
        @confirm="finishRecovery"
      >
        <t-button variant="outline">
          已核对记录，结束本次填写
        </t-button>
      </t-popconfirm>
      <t-steps
        :current="step"
        readonly
      >
        <t-step-item
          v-for="label in stepLabels"
          :key="label"
          :title="label"
        />
      </t-steps>
      <t-alert
        v-if="error"
        theme="error"
        :message="error"
        close
        @close="error = ''"
      />
      <t-loading :loading="loadingOptions">
        <template v-if="options">
          <section
            v-if="step === 0"
            class="expense-claim-create__section"
          >
            <t-form label-align="top">
              <t-form-item
                label="业务类型"
                required-mark
              >
                <t-radio-group v-model="form.claimType">
                  <t-radio value="reimbursement">
                    费用报销
                  </t-radio>
                  <t-radio value="loan">
                    暂支备用金 / 借款
                  </t-radio>
                  <t-radio value="incidental_expense">
                    零星费用
                  </t-radio>
                </t-radio-group>
              </t-form-item>

              <t-form-item
                v-if="form.claimType === 'reimbursement'"
                label="关联原采购申请（员工垫付报销，可选）"
              >
                <t-select
                  v-model="form.linkedProcurementKey"
                  :options="linkedProcurementOptions"
                  :loading="selectableBatchLoading"
                  clearable
                  filterable
                  placeholder="不选＝普通员工报销；如需报销已批准采购单的垫付款项，请直接选择原采购单"
                />
                <p class="expense-claim-create__hint">
                  {{ selectableBatchMessage || "关联综合采购的员工垫付报销会包含副总经理审批节点；关联零星材料采购走 4 岗并联审批，仅限垫付人本人发起。" }}
                </p>
                <t-alert
                  v-if="selectedProcurement"
                  theme="info"
                  :message="`已关联${selectedProcurement.kind === 'general' ? '综合采购' : '零星材料采购'} ${selectedProcurement.code}（${selectedProcurement.projectName} · ${selectedProcurement.categoryLabel}）${selectedProcurement.kind === 'general' ? '，审批流含副总经理节点' : ''}`"
                />
                <t-alert
                  v-else-if="selectedPurchaseBatch"
                  theme="info"
                  :message="`原采购 ${selectedPurchaseBatch.procurementCode ?? '待核对'} · ${selectedPurchaseBatch.supplierName}；剩余可付 ${centsTextToYuanText(selectedPurchaseBatch.availableAmountCents)} 元`"
                />
              </t-form-item>

              <t-form-item
                v-if="form.claimType === 'incidental_expense'"
                label="零星费用分类"
                required-mark
              >
                <t-select
                  v-model="form.incidentalExpenseCategory"
                  :options="incidentalExpenseCategoryOptions"
                  placeholder="选择零星费用分类"
                />
              </t-form-item>

              <t-form-item
                v-if="form.claimType === 'loan'"
                label="放款渠道"
                required-mark
              >
                <t-radio-group v-model="form.loanFundingChannel">
                  <t-radio value="public_cash">
                    现金（综合部主管现金放款）
                  </t-radio>
                  <t-radio value="company">
                    公司（财务/出纳公司放款）
                  </t-radio>
                </t-radio-group>
                <p class="expense-claim-create__hint">
                  无需提前选择使用单位；审批通过后按所选渠道放款（财务主管或综合部主管可留痕改换渠道），后续通过同范围报销自动冲账或退还余款结清。
                </p>
              </t-form-item>

              <div class="jg-form-grid--2">
                <t-form-item
                  :label="form.claimType === 'loan' ? '所属项目（选填）' : '项目'"
                  :required-mark="form.claimType === 'incidental_expense'"
                >
                  <t-select
                    :key="`${form.claimType}:${isSelfApplicant}`"
                    v-model="form.projectId"
                    :options="projectOptions"
                    :disabled="form.claimType === 'incidental_expense' && !availableProjects.length"
                    :placeholder="form.claimType === 'incidental_expense' && !availableProjects.length ? '暂无可申请的所属项目' : form.claimType === 'loan' ? '选项目须项目经理审批；不选则免项目经理审批' : '选择所属项目，或选择非项目报销（公司日常）'"
                  />
                </t-form-item>
                <t-form-item
                  v-if="form.claimType !== 'loan'"
                  :label="form.projectId ? '拟付款主体' : '承担与付款主体'"
                  required-mark
                >
                  <t-select
                    v-model="form.paymentSubjectChoice"
                    :options="paymentSubjectOptions"
                    :placeholder="form.projectId ? '选择我方公司、公共现金或待付款时确定' : '选择主体公司或公共现金'"
                  />
                </t-form-item>
                <t-form-item
                  v-if="form.claimType === 'loan'"
                  label="预计清账日期（选填）"
                >
                  <t-input
                    v-model="form.loanExpectedClearanceOn"
                    type="date"
                  />
                </t-form-item>
              </div>

              <t-alert
                v-if="form.projectId && form.claimType !== 'loan'"
                theme="info"
                message="成本归属：归属本项目（审批通过后直接计入本项目经营成本，无需再指定单一公司承担；实际付款时仍可按真实出钱账户选择公司户或公共现金）。"
              />

              <t-form-item
                label="报销人 / 借款人"
                required-mark
              >
                <t-radio-group
                  v-model="form.applicantMode"
                  :disabled="lockedToSelfApplicant"
                >
                  <t-radio value="self">
                    本人
                  </t-radio>
                  <t-radio
                    v-if="options.canProxy !== false"
                    value="system_user"
                  >
                    选择系统同事
                  </t-radio>
                  <t-radio
                    v-if="options.canProxy !== false && form.claimType !== 'loan'"
                    value="no_account"
                  >
                    手填报销人姓名
                  </t-radio>
                </t-radio-group>
                <p class="expense-claim-create__hint">
                  {{ lockedToSelfApplicant
                    ? "关联原采购批次垫付报销仅限垫付人本人发起，以守住采购批次与资金归属一致。"
                    : "系统会自动留存当前登录账号为「经办人」，并单独记录实际「报销人」用于审批与资金追溯。" }}
                </p>
              </t-form-item>

              <t-form-item
                v-if="form.applicantMode !== 'no_account'"
                label="选择人员"
                required-mark
              >
                <t-select
                  v-model="form.applicantUserId"
                  :options="applicantOptions"
                  :disabled="form.applicantMode === 'self' || lockedToSelfApplicant"
                  filterable
                  placeholder="请选择报销人"
                />
              </t-form-item>

              <div
                v-else
                class="jg-form-grid--2"
              >
                <t-form-item
                  label="报销人姓名"
                  required-mark
                >
                  <t-input
                    v-model="form.applicantName"
                    placeholder="请直接输入报销人姓名"
                  />
                </t-form-item>
                <t-form-item label="联系电话（选填）">
                  <t-input
                    v-model="form.applicantPhone"
                    placeholder="选填，便于财务或综合部核对联系"
                  />
                </t-form-item>
              </div>
            </t-form>
          </section>

          <section
            v-else-if="step === 1"
            class="expense-claim-create__section"
          >
            <ExpenseClaimApplicationFields
              v-model="applicationFields"
              :definition="form.claimType === 'reimbursement' ? (reimbursementDefinition ?? options.entryDefinition) : options.entryDefinition"
            />
            <div
              v-if="form.claimType === 'reimbursement'"
              class="expense-claim-create__categories"
            >
              <span>公司常用费用类别（点击新增一行；也可在表格内直接输入新类别）：</span>
              <t-tag
                v-for="category in expenseCategoryOptions"
                :key="category.name"
                variant="light"
                @click="addLineWithCategory(category.name)"
              >
                {{ category.name }}{{ category.usageCount ? `（${category.usageCount}）` : "" }}
              </t-tag>
            </div>
            <t-alert
              v-if="selectedPurchaseBatch"
              theme="info"
              :message="`关联原采购报销沿用原类别「${selectedPurchaseBatch.categoryLabel ?? '待核对'}」；数量可留空，有值时最多 4 位小数。`"
            />
            <ExpenseClaimLineEditor
              v-if="form.claimType === 'reimbursement'"
              v-model="form.lines"
              :definition="reimbursementDefinition ?? options.entryDefinition"
            />
            <t-alert
              v-else-if="form.claimType === 'loan'"
              theme="info"
              message="暂支备用金无需填写报销明细；审批通过后按渠道放款，后续通过同范围报销自动冲账或退还余款结清。"
            />
            <t-alert
              v-else
              theme="info"
              message="零星费用不填写报销明细，按所选分类提交审批。"
            />
          </section>

          <section
            v-else-if="step === 2"
            class="expense-claim-create__section"
          >
            <t-form label-align="top">
              <t-form-item label="收款方式">
                <t-select
                  v-model="form.paymentMethod"
                  :options="[{ label: '银行转账', value: 'bank_transfer' }, { label: '现金', value: 'cash' }]"
                />
              </t-form-item>
              <ExpenseClaimPayeeFields
                v-model="payeeFields"
                :definition="options.entryDefinition"
                :is-incidental="form.claimType === 'incidental_expense'"
                :payee-name-error="payeeNameError"
              />
            </t-form>
          </section>

          <section
            v-else
            class="expense-claim-create__section"
          >
            <t-descriptions
              :column="1"
              bordered
            >
              <t-descriptions-item label="业务类型">
                {{ form.claimType === "loan" ? "暂支备用金 / 借款" : form.claimType === "incidental_expense" ? "零星费用" : "费用报销" }}
              </t-descriptions-item>
              <t-descriptions-item
                v-if="form.claimType === 'loan'"
                label="放款渠道"
              >
                {{ loanFundingChannelLabel }}
              </t-descriptions-item>
              <t-descriptions-item label="项目">
                {{ selectedProjectLabel }}
              </t-descriptions-item>
              <t-descriptions-item
                v-if="form.claimType !== 'loan'"
                label="成本归属"
              >
                {{ selectedCostBearingLabel }}
              </t-descriptions-item>
              <t-descriptions-item
                v-if="form.claimType !== 'loan'"
                label="拟付款主体"
              >
                {{ selectedPaymentSubjectLabel }}
              </t-descriptions-item>
              <t-descriptions-item
                v-if="form.claimType === 'loan' && form.loanExpectedClearanceOn"
                label="预计清账日期"
              >
                {{ form.loanExpectedClearanceOn }}
              </t-descriptions-item>
              <t-descriptions-item label="报销人 / 借款人">
                {{ applicantSummaryText }}
              </t-descriptions-item>
              <t-descriptions-item label="经办人">
                {{ auth.user?.name ?? "当前登录账号" }}
              </t-descriptions-item>
              <t-descriptions-item label="事由">
                {{ form.reason || "未填写" }}
              </t-descriptions-item>
              <t-descriptions-item label="申请金额">
                {{ form.requestedAmountYuan ? `¥${form.requestedAmountYuan}` : "金额待填写" }}
              </t-descriptions-item>
              <t-descriptions-item label="费用明细">
                {{ form.claimType === "reimbursement" ? `${form.lines.length} 行；合计 ${lineTotalYuan === null ? "金额待核对" : `${lineTotalYuan} 元`}` : "不适用" }}
              </t-descriptions-item>
              <t-descriptions-item
                v-if="selectedPurchaseBatch"
                label="原采购批次"
              >
                {{ selectedPurchaseBatch.procurementCode ?? "待核对" }} · {{ selectedPurchaseBatch.supplierName }} · 剩余可付 {{ centsTextToYuanText(selectedPurchaseBatch.availableAmountCents) }} 元
              </t-descriptions-item>
              <t-descriptions-item
                v-if="form.claimType === 'incidental_expense'"
                label="零星费用分类"
              >
                {{ incidentalExpenseCategoryOptions.find((option) => option.value === form.incidentalExpenseCategory)?.label ?? "未选择" }}
              </t-descriptions-item>
            </t-descriptions>
            <t-alert
              theme="info"
              message="保存只创建新版费用草稿并分配正式编号；不会提交审批、放款、付款或改写任何旧项目支出。"
            />
          </section>
        </template>
      </t-loading>
    </section>

    <template #footer>
      <t-button
        variant="outline"
        :disabled="saving"
        @click="requestBack"
      >
        取消
      </t-button>
      <t-button
        v-if="step > 0"
        variant="outline"
        :disabled="saving"
        @click="previous"
      >
        上一步
      </t-button>
      <t-button
        v-if="step < 3"
        theme="primary"
        :disabled="loadingOptions || saving || submissionUncertain"
        @click="next"
      >
        下一步
      </t-button>
      <t-button
        v-else
        theme="primary"
        :loading="saving"
        :disabled="submissionUncertain"
        @click="save"
      >
        保存草稿
      </t-button>
    </template>
  </JgActionPageShell>

  <t-dialog
    v-model:visible="leaveConfirmVisible"
    header="离开新建费用申请"
    body="当前填写内容尚未保存为正式草稿，系统已自动暂存在本机。确定现在离开吗？"
    :confirm-btn="{ content: '离开页面', theme: 'primary' }"
    cancel-btn="继续填写"
    :close-on-overlay-click="false"
    @confirm="confirmLeavePage"
    @cancel="cancelLeavePage"
    @close="cancelLeavePage"
  />
</template>

<style scoped>
.expense-claim-create {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  padding: var(--jg-space-xl);
}

.expense-claim-create__hint {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-create__categories {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  align-items: center;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-create__section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
}

.recovery-message {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

@media (max-width: 720px) {
  .expense-claim-create {
    padding: var(--jg-space-lg);
  }
}
</style>
