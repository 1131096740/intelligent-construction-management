<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { type UploadFile } from "tdesign-vue-next";
import { toastSuccess } from "../../lib/feedback-toast";
import { useAuthStore } from "../../auth/auth.store";
import BankFeeOptionalField from "../../components/BankFeeOptionalField.vue";
import FundSourceAutoPoolFieldset from "../../components/FundSourceAutoPoolFieldset.vue";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import { parseOptionalBankFeeYuanToCentsString } from "../../lib/bank-fee-input";
import {
  createOfflinePaidBackfill,
  fetchOfflinePaidBackfillDetail,
  fetchOfflinePaidBackfillOptions,
  resubmitOfflinePaidBackfill,
  updateOfflinePaidBackfillDraft,
  uploadOfflinePaidBackfillProofFile,
  type OfflineBackfillBusinessType,
  type OfflineBackfillFileMeta,
  type OfflineBackfillLoanOffsetStatus,
  type OfflineBackfillOpeningTreatment,
  type OfflineBackfillOptionsReadModel,
  type OfflineBackfillStatus
} from "../../api/offline-paid-backfill.api";
import { formatUnknownApiError } from "../../api/error-message";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgSubmitResult from "../../components/JgSubmitResult.vue";
import { useServerFormDraft } from "../../composables/useServerFormDraft";
import type { UserFormDraftAttachmentInput } from "../../api/user-form-draft.api";
import { notifySaveDraftAndStartNextResult } from "../../lib/form-draft-next";
import { centsTextToInputYuanText, centsTextToYuanText, yuanTextToCentsText } from "../../lib/money";
import {
  buildExternalLoanBorrowerAutoCompleteOptions,
  filterExternalLoanBorrowerOption,
  findExternalLoanBorrowerByName,
  findSameNameSystemUser
} from "../../lib/external-loan-borrower";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";
import {
  extractDraftAttachmentMeta,
  formatBackfillOpeningTreatmentLabel,
  formatDraftAmountText,
  readDraftBoolean,
  readDraftString
} from "./fund-form-draft.helpers";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const backfillScopePrefix = `offline-backfill:${crypto.randomUUID()}`;
const approvalPickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const paymentPickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const invoicePickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const repaymentPickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const stagedFilesBySlot = reactive<Record<"approval" | "payment" | "invoice" | "repayment", UploadFile[]>>({
  approval: [],
  payment: [],
  invoice: [],
  repayment: []
});
const runAttachmentMutation = async (task: () => Promise<void>) => { await task(); };

const editId = computed(() => (typeof route.params.id === "string" ? route.params.id : null));
const isResubmit = computed(() => Boolean(editId.value));
const editStatus = ref<OfflineBackfillStatus | null>(null);
const isDraftEdit = computed(() => Boolean(editId.value) && editStatus.value === "draft");
const loading = ref(true);
const submitting = ref(false);
const savingEntityDraft = ref(false);
const loadError = ref("");
const submitError = ref("");
const options = ref<OfflineBackfillOptionsReadModel | null>(null);
const editRevision = ref(1);
const editCode = ref("");

const uploadingSlot = ref<string | null>(null);
const approvalProofFile = ref<OfflineBackfillFileMeta | null>(null);
const paymentVoucherFile = ref<OfflineBackfillFileMeta | null>(null);
const invoiceFile = ref<OfflineBackfillFileMeta | null>(null);
const repaymentVoucherFile = ref<OfflineBackfillFileMeta | null>(null);
const allocationInputs = reactive<Record<string, string>>({});
const initialBackfillSignature = ref("");
const draftRecheckWarnings = ref<string[]>([]);
const applyingDraftState = ref(false);
const submittedResult = ref<{
  code: string;
  statusLabel: string;
  statusTone: "success" | "primary";
  title: string;
  subtitle: string;
  amountCents: string;
  businessTypeLabel: string;
  scopeLabel: string;
  payeeLabel: string;
  payeeName: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);

const form = reactive({
  businessType: "expense_reimbursement" as OfflineBackfillBusinessType,
  scopeKey: "",
  openingTreatment: "post_opening_deduct" as OfflineBackfillOpeningTreatment,
  paidOn: chinaDateOnly(),
  paidAmountYuan: "",
  bankFeeYuan: "",
  projectId: "",
  expenseCategory: "",
  costCategoryCode: "",
  payeeName: "",
  loanBorrowerMode: "system_user" as "system_user" | "no_account",
  loanBorrowerUserId: "",
  loanBorrowerName: "",
  loanBorrowerPhone: "",
  loanOffsetStatus: "none" as OfflineBackfillLoanOffsetStatus,
  loanOffsetAmountYuan: "",
  loanRepaidAmountYuan: "",
  summary: "",
  reason: "",
  offlineDocumentNo: "",
  note: "",
  combinedApprovalAndPaymentProof: false,
  confirmationPassword: "",
  idempotencyKey: crypto.randomUUID()
});

const businessTypeOptions: Array<{ label: string; value: OfflineBackfillBusinessType; desc: string }> = [
  { label: "费用报销", value: "expense_reimbursement", desc: "员工垫付后线下审批并已付款的报销单" },
  { label: "无合同日常直接付款", value: "incidental_expense", desc: "差旅、餐费、水电、工地杂费等无合同支出" },
  { label: "零星材料采购付款", value: "spot_procurement_payment", desc: "无合同零星材料/配件已付单据" },
  { label: "员工暂支备用金", value: "employee_loan", desc: "已借出现金/款项，支持未冲抵、部分冲抵与已全额发票冲抵" }
];

const loanOffsetOptions: Array<{ label: string; value: OfflineBackfillLoanOffsetStatus }> = [
  { label: "未冲抵（全额挂账员工暂支余额，后续报销自动冲抵）", value: "none" },
  { label: "部分冲抵 / 部分已退回（仅剩余欠款挂账，已冲抵部分入成本）", value: "partial" },
  { label: "已全部发票冲抵结清（员工欠款为 ¥0，全额计入项目/公司成本）", value: "full" }
];

const selectedAccount = computed(
  () => options.value?.accounts.find(account => account.scopeKey === form.scopeKey) ?? null
);

const externalLoanBorrowerOptions = computed(() =>
  buildExternalLoanBorrowerAutoCompleteOptions(options.value?.externalLoanBorrowers)
);

const sameNameSystemEmployee = computed(() =>
  form.businessType === "employee_loan" && form.loanBorrowerMode === "no_account"
    ? findSameNameSystemUser(options.value?.employees, form.loanBorrowerName)
    : null
);

function handleSelectExternalLoanBorrower(selectedValue: string) {
  const matched = findExternalLoanBorrowerByName(options.value?.externalLoanBorrowers, selectedValue);
  form.loanBorrowerName = matched ? matched.name : selectedValue;
  if (matched) {
    form.loanBorrowerPhone = matched.phone ?? "";
  }
}

const canDeductCurrentBalance = computed(() =>
  Boolean(selectedAccount.value?.allowedOpeningTreatments.includes("post_opening_deduct"))
);

const isSameDayAsOpening = computed(() =>
  Boolean(selectedAccount.value && form.paidOn && form.paidOn === selectedAccount.value.asOfDate)
);

const isBeforeOpeningDate = computed(() =>
  Boolean(selectedAccount.value && form.paidOn && form.paidOn < selectedAccount.value.asOfDate)
);

const isAfterOpeningDate = computed(() =>
  Boolean(selectedAccount.value && form.paidOn && form.paidOn > selectedAccount.value.asOfDate)
);

const postOpeningDeductDisabled = computed(
  () => !canDeductCurrentBalance.value || isBeforeOpeningDate.value
);

const includedInOpeningDisabled = computed(() => isAfterOpeningDate.value);

const eligibleSources = computed(() => {
  const account = selectedAccount.value;
  if (!account) return [];
  return account.sources.filter(source => {
    if (Number(source.amountYuan) <= 0) return false;
    return (
      source.projectStatus === "project" ||
      source.projectStatus === "pending" ||
      source.projectStatus === "company_daily"
    );
  });
});

const manualSourceMode = ref(false);
watch(() => form.scopeKey, () => {
  manualSourceMode.value = false;
});
const backfillAutoPoolSources = computed(() =>
  eligibleSources.value.map(source => ({
    id: source.id,
    label: source.sourceStatus === "known" ? (source.sourceName || "已核来源") : "出资方待核对",
    subLabel: sourceProjectLabel(source),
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

function parseYuanToCentsString(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return BigInt(yuanTextToCentsText(trimmed));
  } catch {
    return null;
  }
}

const paidAmountCents = computed(() => parseYuanToCentsString(form.paidAmountYuan));
const loanOffsetCents = computed(() =>
  form.loanOffsetStatus === "full"
    ? (paidAmountCents.value ?? 0n)
    : form.loanOffsetStatus === "partial"
      ? (parseYuanToCentsString(form.loanOffsetAmountYuan) ?? 0n)
      : 0n
);
const loanRepaidCents = computed(() =>
  form.loanOffsetStatus === "partial" && form.openingTreatment === "included_in_opening"
    ? (parseYuanToCentsString(form.loanRepaidAmountYuan) ?? 0n)
    : 0n
);
const remainingLoanCents = computed(() => {
  const paid = paidAmountCents.value ?? 0n;
  const rem = paid - loanOffsetCents.value - loanRepaidCents.value;
  return rem < 0n ? 0n : rem;
});

const sourceProjectLabel = (source: { projectStatus: string; projectId: string | null }) => {
  if (source.projectStatus === "project") {
    return options.value?.projects.find(p => p.id === source.projectId)?.name ?? "项目专款";
  }
  return source.projectStatus === "company_daily" ? "公司日常" : "项目归属待核对";
};

function syncSingleEligibleSource() {
  if (form.openingTreatment !== "post_opening_deduct") return;
  const eligible = eligibleSources.value;
  const eligibleIds = new Set(eligible.map(s => s.id));
  for (const key of Object.keys(allocationInputs)) {
    if (!eligibleIds.has(key)) delete allocationInputs[key];
  }
  if (eligible.length === 1 && paidAmountCents.value && paidAmountCents.value > 0n) {
    allocationInputs[eligible[0]!.id] = centsTextToInputYuanText(paidAmountCents.value.toString());
  }
}

watch(
  () => [form.scopeKey, form.paidOn],
  () => {
    if (applyingDraftState.value) return;
    const account = selectedAccount.value;
    if (!account) return;
    if (form.paidOn && form.paidOn < account.asOfDate) {
      form.openingTreatment = "included_in_opening";
      return;
    }
    if (form.paidOn && form.paidOn > account.asOfDate) {
      if (account.allowedOpeningTreatments.includes("post_opening_deduct")) {
        form.openingTreatment = "post_opening_deduct";
      }
      return;
    }
    if (!account.allowedOpeningTreatments.includes("post_opening_deduct")) {
      form.openingTreatment = "included_in_opening";
    }
  }
);

watch(
  () => [form.scopeKey, form.projectId, form.openingTreatment, form.paidAmountYuan],
  () => {
    if (applyingDraftState.value) return;
    if (form.openingTreatment === "post_opening_deduct") {
      form.loanRepaidAmountYuan = "";
      repaymentVoucherFile.value = null;
    }
    syncSingleEligibleSource();
  }
);

watch(
  () => form.expenseCategory,
  (category) => {
    const preset = options.value?.expenseCategories.find(item => item.label === category);
    if (preset) form.costCategoryCode = preset.costCategoryCode;
  }
);

const totalAllocatedCents = computed(() => {
  let sum = 0n;
  for (const source of eligibleSources.value) {
    const cents = parseYuanToCentsString(allocationInputs[source.id] ?? "");
    if (cents && cents > 0n) sum += cents;
  }
  return sum;
});

const draftEnabled = computed(() => !isResubmit.value);
const formDraft = useServerFormDraft({
  formKey: "offline_paid_backfill",
  schemaVersion: 1,
  enabled: draftEnabled,
  autoRestoreFromRoute: false,
  isSubmitting: submitting,
  getSnapshot: () => {
    const accountName = selectedAccount.value?.name ?? "";
    const summaryBrief = form.summary.trim().slice(0, 24);
    const titleBase = accountName ? `${accountName} · 线下已付补录` : "线下已付补录";
    const sourceAllocations: Record<string, string> = {};
    const savedSourceBalances: Record<string, string> = {};
    for (const [sourceId, val] of Object.entries(allocationInputs)) {
      if (typeof val === "string" && val.trim()) {
        sourceAllocations[sourceId] = val.trim();
        const matchedSource = eligibleSources.value.find(item => item.id === sourceId);
        if (matchedSource) {
          savedSourceBalances[sourceId] = matchedSource.amountYuan;
        }
      }
    }
    const attachments: UserFormDraftAttachmentInput[] = [];
    if (approvalProofFile.value) attachments.push({ slotKey: "approval", fileId: approvalProofFile.value.id });
    if (paymentVoucherFile.value) attachments.push({ slotKey: "payment", fileId: paymentVoucherFile.value.id });
    if (invoiceFile.value) attachments.push({ slotKey: "invoice", fileId: invoiceFile.value.id });
    if (repaymentVoucherFile.value) attachments.push({ slotKey: "repayment", fileId: repaymentVoucherFile.value.id });

    return {
      title: summaryBrief ? `${titleBase}（${summaryBrief}）` : titleBase,
      amountText: formatDraftAmountText(form.paidAmountYuan),
      projectId: form.projectId || null,
      scopeKey: form.scopeKey || null,
      payload: {
        businessType: form.businessType,
        scopeKey: form.scopeKey,
        openingTreatment: form.openingTreatment,
        paidOn: form.paidOn,
        paidAmountYuan: form.paidAmountYuan,
        projectId: form.projectId,
        expenseCategory: form.expenseCategory,
        costCategoryCode: form.costCategoryCode,
        payeeName: form.payeeName,
        loanBorrowerMode: form.loanBorrowerMode,
        loanBorrowerUserId: form.loanBorrowerUserId,
        loanBorrowerName: form.loanBorrowerName,
        loanBorrowerPhone: form.loanBorrowerPhone,
        loanOffsetStatus: form.loanOffsetStatus,
        loanOffsetAmountYuan: form.loanOffsetAmountYuan,
        loanRepaidAmountYuan: form.loanRepaidAmountYuan,
        summary: form.summary,
        reason: form.reason,
        offlineDocumentNo: form.offlineDocumentNo,
        note: form.note,
        combinedApprovalAndPaymentProof: form.combinedApprovalAndPaymentProof,
        sourceAllocations,
        savedOpeningTreatment: form.openingTreatment,
        savedAnchorAsOfDate: selectedAccount.value?.asOfDate ?? null,
        savedSourceBalances
      },
      attachments
    };
  },
  applyDraft: async (draft) => {
    const data = draft.payload ?? {};
    const warnings: string[] = [];
    applyingDraftState.value = true;
    try {
      const rawBizType = readDraftString(data, "businessType", "expense_reimbursement");
      const validBizTypes = ["expense_reimbursement", "incidental_expense", "spot_procurement_payment", "employee_loan"];
      form.businessType = (validBizTypes.includes(rawBizType)
        ? rawBizType
        : "expense_reimbursement") as OfflineBackfillBusinessType;

      const accounts = options.value?.accounts ?? [];
      const savedScopeKey = readDraftString(data, "scopeKey");
      if (savedScopeKey) {
        if (accounts.some(acc => acc.scopeKey === savedScopeKey)) {
          form.scopeKey = savedScopeKey;
        } else {
          form.scopeKey = "";
          warnings.push("原草稿所选付款账户已失效或不在当前可用列表，请重新选择付款账户");
        }
      } else {
        form.scopeKey = "";
      }

      const savedProjectId = readDraftString(data, "projectId");
      if (savedProjectId) {
        if ((options.value?.projects ?? []).some(p => p.id === savedProjectId)) {
          form.projectId = savedProjectId;
        } else {
          form.projectId = "";
          warnings.push("原草稿所选归属项目已不在当前可选列表，请重新确认归属项目");
        }
      } else {
        form.projectId = "";
      }

      const savedBorrowerId = readDraftString(data, "loanBorrowerUserId");
      const savedBorrowerName = readDraftString(data, "loanBorrowerName");
      const savedBorrowerPhone = readDraftString(data, "loanBorrowerPhone");
      const rawBorrowerMode = readDraftString(data, "loanBorrowerMode");
      form.loanBorrowerMode =
        rawBorrowerMode === "no_account" || (!savedBorrowerId && Boolean(savedBorrowerName))
          ? "no_account"
          : "system_user";
      form.loanBorrowerName = savedBorrowerName;
      form.loanBorrowerPhone = savedBorrowerPhone;
      if (form.loanBorrowerMode === "system_user" && savedBorrowerId) {
        if ((options.value?.employees ?? []).some(u => u.id === savedBorrowerId)) {
          form.loanBorrowerUserId = savedBorrowerId;
        } else {
          form.loanBorrowerUserId = "";
          warnings.push("原草稿所选借款员工已不在当前员工列表，请重新选择");
        }
      } else {
        form.loanBorrowerUserId = "";
      }

      form.paidOn = readDraftString(data, "paidOn", chinaDateOnly());
      form.paidAmountYuan = readDraftString(data, "paidAmountYuan");
      form.expenseCategory = readDraftString(data, "expenseCategory");
      form.costCategoryCode = readDraftString(data, "costCategoryCode");
      form.payeeName = readDraftString(data, "payeeName");
      const rawOffsetStatus = readDraftString(data, "loanOffsetStatus", "none");
      form.loanOffsetStatus = (["none", "partial", "full"].includes(rawOffsetStatus)
        ? rawOffsetStatus
        : "none") as OfflineBackfillLoanOffsetStatus;
      form.loanOffsetAmountYuan = readDraftString(data, "loanOffsetAmountYuan");
      form.loanRepaidAmountYuan = readDraftString(data, "loanRepaidAmountYuan");
      form.summary = readDraftString(data, "summary");
      form.reason = readDraftString(data, "reason");
      form.offlineDocumentNo = readDraftString(data, "offlineDocumentNo");
      form.note = readDraftString(data, "note");
      form.combinedApprovalAndPaymentProof = readDraftBoolean(data, "combinedApprovalAndPaymentProof", false);
      form.confirmationPassword = "";

      approvalProofFile.value = extractDraftAttachmentMeta(draft.attachments, "approval");
      paymentVoucherFile.value = extractDraftAttachmentMeta(draft.attachments, "payment");
      invoiceFile.value = extractDraftAttachmentMeta(draft.attachments, "invoice");
      repaymentVoucherFile.value = extractDraftAttachmentMeta(draft.attachments, "repayment");

      const savedTreatment = readDraftString(
        data,
        "savedOpeningTreatment",
        readDraftString(data, "openingTreatment", "post_opening_deduct")
      );
      let nextTreatment: OfflineBackfillOpeningTreatment =
        savedTreatment === "included_in_opening" ? "included_in_opening" : "post_opening_deduct";

      const acc = selectedAccount.value;
      if (acc) {
        if (!acc.allowedOpeningTreatments.includes("post_opening_deduct")) {
          nextTreatment = "included_in_opening";
        } else if (form.paidOn && form.paidOn < acc.asOfDate) {
          nextTreatment = "included_in_opening";
        } else if (form.paidOn && form.paidOn > acc.asOfDate) {
          nextTreatment = "post_opening_deduct";
        }
      }
      form.openingTreatment = nextTreatment;
      if (form.openingTreatment === "post_opening_deduct") {
        form.loanRepaidAmountYuan = "";
        repaymentVoucherFile.value = null;
      }

      const savedAnchorAsOfDate = readDraftString(data, "savedAnchorAsOfDate");
      const currentAsOfDate = acc?.asOfDate ?? null;
      if (
        (savedTreatment === "included_in_opening" || savedTreatment === "post_opening_deduct") &&
        form.openingTreatment !== savedTreatment
      ) {
        warnings.push(
          `原草稿保存时的余额口径为「${formatBackfillOpeningTreatmentLabel(savedTreatment)}」，因账户最近余额核对日（${currentAsOfDate ?? "未登记"}）推进或权限变化，已自动调整为「${formatBackfillOpeningTreatmentLabel(form.openingTreatment)}」，请核对后再提交`
        );
      } else if (savedAnchorAsOfDate && currentAsOfDate && savedAnchorAsOfDate !== currentAsOfDate) {
        warnings.push(
          `付款账户最近余额核对日已由 ${savedAnchorAsOfDate} 更新为 ${currentAsOfDate}，请复核付款日期与扣减口径`
        );
      }

      for (const key of Object.keys(allocationInputs)) {
        delete allocationInputs[key];
      }
      const rawAllocations = data.sourceAllocations;
      const savedAllocations =
        rawAllocations && typeof rawAllocations === "object" && !Array.isArray(rawAllocations)
          ? (rawAllocations as Record<string, unknown>)
          : {};
      const rawSavedBalances = data.savedSourceBalances;
      const savedBalances =
        rawSavedBalances && typeof rawSavedBalances === "object" && !Array.isArray(rawSavedBalances)
          ? (rawSavedBalances as Record<string, unknown>)
          : {};

      if (form.openingTreatment === "post_opening_deduct") {
        const eligibleMap = new Map(eligibleSources.value.map(item => [item.id, item]));
        let missingSourceCount = 0;
        for (const [sourceId, rawAmount] of Object.entries(savedAllocations)) {
          if (typeof rawAmount !== "string" || !rawAmount.trim()) continue;
          const currentSource = eligibleMap.get(sourceId);
          if (!currentSource) {
            missingSourceCount += 1;
            continue;
          }
          allocationInputs[sourceId] = rawAmount.trim();
          const allocCents = parseYuanToCentsString(rawAmount.trim());
          const availCents = parseYuanToCentsString(currentSource.amountYuan);
          const sourceLabel = currentSource.sourceStatus === "known"
            ? (currentSource.sourceName || "已列明来源")
            : "出资方待核对";
          if (allocCents !== null && availCents !== null && allocCents > availCents) {
            warnings.push(
              `资金来源池「${sourceLabel}」当前可用余额（${formatLedgerMoney(currentSource.amountYuan)}）低于草稿原分配金额（${formatLedgerMoney(rawAmount.trim())}），请调整来源分配`
            );
          } else {
            const prevBal = savedBalances[sourceId];
            if (typeof prevBal === "string" && prevBal && prevBal !== currentSource.amountYuan) {
              warnings.push(
                `资金来源池「${sourceLabel}」可用余额已由 ${formatLedgerMoney(prevBal)} 变动为 ${formatLedgerMoney(currentSource.amountYuan)}，请复核来源分配`
              );
            }
          }
        }
        if (missingSourceCount > 0) {
          warnings.push(`原草稿中有 ${missingSourceCount} 笔资金来源池已失效、余额归零或不再符合当前项目归属，请重新核对来源分配`);
        }
        await nextTick();
        if (
          paidAmountCents.value &&
          paidAmountCents.value > 0n &&
          Object.keys(savedAllocations).length > 0 &&
          totalAllocatedCents.value !== paidAmountCents.value
        ) {
          warnings.push("草稿恢复后的资金来源池已分配合计与实际付款金额不一致，请核对后再提交");
        }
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
  const preservedScopeKey = form.scopeKey;
  applyingDraftState.value = true;
  try {
    let refreshError = "";
    try {
      options.value = await fetchOfflinePaidBackfillOptions();
    } catch (failure) {
      refreshError = formatUnknownApiError(failure, "刷新最新付款账户与来源池选项失败，请重试");
    }
    const accounts = options.value?.accounts ?? [];
    form.businessType = "expense_reimbursement";
    form.scopeKey = preservedScopeKey && accounts.some(a => a.scopeKey === preservedScopeKey)
      ? preservedScopeKey
      : (accounts[0]?.scopeKey ?? "");
    form.paidOn = chinaDateOnly();
    form.openingTreatment = selectedAccount.value?.allowedOpeningTreatments.includes("post_opening_deduct")
      ? "post_opening_deduct"
      : "included_in_opening";
    form.paidAmountYuan = "";
    form.bankFeeYuan = "";
    form.projectId = "";
    form.expenseCategory = "";
    form.costCategoryCode = "";
    form.payeeName = "";
    form.loanBorrowerMode = "system_user";
    form.loanBorrowerUserId = "";
    form.loanBorrowerName = "";
    form.loanBorrowerPhone = "";
    form.loanOffsetStatus = "none";
    form.loanOffsetAmountYuan = "";
    form.loanRepaidAmountYuan = "";
    form.summary = "";
    form.reason = "";
    form.offlineDocumentNo = "";
    form.note = "";
    form.combinedApprovalAndPaymentProof = false;
    form.confirmationPassword = "";
    form.idempotencyKey = crypto.randomUUID();
    manualSourceMode.value = false;
    approvalProofFile.value = null;
    paymentVoucherFile.value = null;
    invoiceFile.value = null;
    repaymentVoucherFile.value = null;
    stagedFilesBySlot.approval = [];
    stagedFilesBySlot.payment = [];
    stagedFilesBySlot.invoice = [];
    stagedFilesBySlot.repayment = [];
    for (const key of Object.keys(allocationInputs)) {
      delete allocationInputs[key];
    }
    draftRecheckWarnings.value = [];
    submitError.value = refreshError;
    syncSingleEligibleSource();
    await nextTick();
  } finally {
    applyingDraftState.value = false;
  }
}

async function handleSaveDraftAndStartNext() {
  if (submitting.value || uploadingSlot.value !== null || formDraft.status.value === "conflict") return;
  const result = await formDraft.saveDraftAndStartNext(resetFormForNextEntry);
  notifySaveDraftAndStartNextResult(result, {
    errorMessage: formDraft.errorMessage.value
  });
}

async function uploadOfflineBackfillProofWithCapability(file: File, idempotencyKey: string) {
  const capability = await fetchOfflinePaidBackfillOptions();
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前岗位无权上传线下已付补录凭据");
  return uploadOfflinePaidBackfillProofFile(file, idempotencyKey);
}

async function createOfflinePaidBackfillWithCapability(
  payload: Parameters<typeof createOfflinePaidBackfill>[0]
) {
  const capability = await fetchOfflinePaidBackfillOptions();
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前岗位无权提交线下已付补录单据");
  return createOfflinePaidBackfill(payload);
}

async function resubmitOfflinePaidBackfillWithCapability(
  id: string,
  payload: Parameters<typeof resubmitOfflinePaidBackfill>[1]
) {
  const capability = await fetchOfflinePaidBackfillDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitOfflinePaidBackfill(id, payload);
}

async function updateOfflinePaidBackfillDraftWithCapability(
  id: string,
  payload: Parameters<typeof updateOfflinePaidBackfillDraft>[1]
) {
  const capability = await fetchOfflinePaidBackfillDetail(id);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许保存草稿");
  return updateOfflinePaidBackfillDraft(id, payload);
}

async function handleSlotFilesChange(
  slot: "approval" | "payment" | "invoice" | "repayment",
  files: UploadFile[]
) {
  stagedFilesBySlot[slot] = files;
  const latest = files[files.length - 1];
  const raw = latest?.raw as (File & { uploadRequestKey?: string }) | undefined;
  if (!(raw instanceof File)) return;
  const requestKey = raw.uploadRequestKey;
  const pickerRef =
    slot === "approval"
      ? approvalPickerRef
      : slot === "payment"
        ? paymentPickerRef
        : slot === "invoice"
          ? invoicePickerRef
          : repaymentPickerRef;
  uploadingSlot.value = slot;
  submitError.value = "";
  try {
    const uploaded = await uploadOfflineBackfillProofWithCapability(raw, crypto.randomUUID());
    if (slot === "approval") approvalProofFile.value = uploaded;
    else if (slot === "payment") paymentVoucherFile.value = uploaded;
    else if (slot === "invoice") invoiceFile.value = uploaded;
    else repaymentVoucherFile.value = uploaded;
    toastSuccess(`已上传：${uploaded.originalName}`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "凭据上传失败");
  } finally {
    if (requestKey) await pickerRef.value?.removeConfirmed([requestKey]);
    uploadingSlot.value = null;
  }
}

function buildBackfillSubmissionPayload(requirePassword: boolean) {
  submitError.value = "";
  if (!selectedAccount.value) {
    submitError.value = "请选择付款账户";
    return null;
  }
  if (isAfterOpeningDate.value && form.openingTreatment === "included_in_opening") {
    submitError.value = !canDeductCurrentBalance.value
      ? `付款日期（${form.paidOn}）晚于该账户最近余额核对日（${selectedAccount.value.asOfDate}），不可选择「已含在当前核对余额内（不动余额）」；核对后扣减公共现金实时余额须由当前现金保管人（综合部主管）本人办理`
      : `付款日期（${form.paidOn}）晚于该账户最近余额核对日（${selectedAccount.value.asOfDate}），该笔支出尚未包含在当前核对余额内，不能选择「已含在当前核对余额内（不动余额）」，请选择「最近余额核对之后实付（扣减当前账户余额）」`;
    return null;
  }
  if (isBeforeOpeningDate.value && form.openingTreatment === "post_opening_deduct") {
    submitError.value = `付款日期（${form.paidOn}）早于该账户最近余额核对日（${selectedAccount.value.asOfDate}），该笔支出已含在当前核对余额内，不能重复扣减当前余额`;
    return null;
  }
  if (!paidAmountCents.value || paidAmountCents.value <= 0n) {
    submitError.value = "请填写有效的实际付款金额（最多两位小数）";
    return null;
  }
  if (form.businessType === "employee_loan") {
    if (form.loanBorrowerMode === "system_user" && !form.loanBorrowerUserId) {
      submitError.value = "请选择借款员工";
      return null;
    }
    if (form.loanBorrowerMode === "no_account" && !form.loanBorrowerName.trim()) {
      submitError.value = "请填写非系统内借款人姓名";
      return null;
    }
  }
  if (!approvalProofFile.value) {
    submitError.value = form.combinedApprovalAndPaymentProof
      ? "请上传签批与付款合并单据"
      : "请上传线下已签批依据";
    return null;
  }
  if (!form.combinedApprovalAndPaymentProof && !paymentVoucherFile.value) {
    submitError.value = "请上传实际付款凭证，或勾选「签批与付款/领款在同一张单据上（合并上传）」";
    return null;
  }

  let sourceAllocations: Array<{ sourceBatchId: string; amountCents: string }> | undefined;
  let autoAllocateSources = false;
  if (form.openingTreatment === "post_opening_deduct") {
    if (!manualSourceMode.value) {
      if (eligibleSources.value.length === 0) {
        submitError.value = "当前账户下暂无可用资金来源，请先核对资金账户余额";
        return null;
      }
      autoAllocateSources = true;
    } else {
      sourceAllocations = eligibleSources.value.flatMap(source => {
        const cents = parseYuanToCentsString(allocationInputs[source.id] ?? "");
        return cents && cents > 0n ? [{ sourceBatchId: source.id, amountCents: cents.toString() }] : [];
      });
      if (!sourceAllocations.length || totalAllocatedCents.value !== paidAmountCents.value) {
        submitError.value = "请填写资金来源池扣减金额，且合计必须等于实际付款金额";
        return null;
      }
    }
  }

  if (requirePassword && selectedAccount.value.requiresPasswordOnSubmit && !isResubmit.value && !form.confirmationPassword.trim()) {
    submitError.value = "公共现金保管人直接生效补录须输入本人当前密码二次确认";
    return null;
  }

  let bankFeeCents: string | undefined;
  try {
    bankFeeCents = parseOptionalBankFeeYuanToCentsString(
      form.bankFeeYuan,
      selectedAccount.value.kind === "company"
    );
  } catch (failure) {
    submitError.value = failure instanceof Error ? failure.message : "银行手续费金额格式不正确";
    return null;
  }

  return {
    businessType: form.businessType,
    scopeKey: form.scopeKey,
    openingTreatment: form.openingTreatment,
    paidOn: form.paidOn,
    paidAmountCents: paidAmountCents.value.toString(),
    ...(bankFeeCents ? { bankFeeCents } : {}),
    projectId: form.projectId || null,
    expenseCategory: form.expenseCategory || null,
    costCategoryCode: form.costCategoryCode || null,
    payeeName: form.businessType === "employee_loan" ? null : form.payeeName.trim(),
    loanBorrowerUserId:
      form.businessType === "employee_loan" && form.loanBorrowerMode === "system_user"
        ? (form.loanBorrowerUserId || null)
        : null,
    loanBorrowerName:
      form.businessType === "employee_loan" && form.loanBorrowerMode === "no_account"
        ? (form.loanBorrowerName.trim() || null)
        : null,
    loanBorrowerPhone:
      form.businessType === "employee_loan" && form.loanBorrowerMode === "no_account"
        ? (form.loanBorrowerPhone.trim() || null)
        : null,
    loanOffsetStatus: form.businessType === "employee_loan" ? form.loanOffsetStatus : null,
    loanOffsetAmountCents: form.businessType === "employee_loan" ? loanOffsetCents.value.toString() : null,
    loanRepaidAmountCents: form.businessType === "employee_loan" ? loanRepaidCents.value.toString() : null,
    summary: form.summary.trim(),
    reason: form.reason.trim() || undefined,
    offlineDocumentNo: form.offlineDocumentNo.trim() || null,
    note: form.note.trim() || null,
    combinedApprovalAndPaymentProof: form.combinedApprovalAndPaymentProof,
    approvalProofFileId: approvalProofFile.value.id,
    paymentVoucherFileId: form.combinedApprovalAndPaymentProof ? null : (paymentVoucherFile.value?.id ?? null),
    invoiceFileId: invoiceFile.value?.id ?? null,
    repaymentVoucherFileId: repaymentVoucherFile.value?.id ?? null,
    expectedRegistrationId: selectedAccount.value.currentRegistrationId,
    ...(autoAllocateSources ? { autoAllocateSources: true } : { sourceAllocations }),
    confirmationPassword: form.confirmationPassword.trim() || undefined,
    idempotencyKey: form.idempotencyKey
  };
}

async function saveEntityDraft() {
  if (!isDraftEdit.value || !editId.value) return;
  const payload = buildBackfillSubmissionPayload(false);
  if (!payload) return;
  savingEntityDraft.value = true;
  try {
    const updated = await updateOfflinePaidBackfillDraftWithCapability(editId.value, {
      ...payload,
      expectedRevision: editRevision.value
    });
    editRevision.value = updated.revision;
    editStatus.value = updated.status;
    initialBackfillSignature.value = currentBackfillSignature.value;
    broadcastWorkItemsMutated(auth.user?.id, `/offline-paid-backfills/${updated.id}/draft`);
    toastSuccess("补录草稿已保存");
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "保存草稿失败，请核对信息后重试");
  } finally {
    savingEntityDraft.value = false;
  }
}

const backLedgerPath = computed(() =>
  typeof route.query.account === "string" ? "/资金账户" : "/费用与报销工作台"
);

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!form.scopeKey) items.push("实际付款账户");
  if (!form.paidOn) items.push("实际付款日期");
  if (!paidAmountCents.value || paidAmountCents.value <= 0n) items.push("实际付款金额（元）");
  if (form.businessType === "employee_loan") {
    if (form.loanBorrowerMode === "system_user" && !form.loanBorrowerUserId) items.push("借款员工");
    if (form.loanBorrowerMode === "no_account" && !form.loanBorrowerName.trim()) items.push("借款人姓名");
  } else if (!form.payeeName.trim()) {
    items.push("收款方");
  }
  if (!form.summary.trim()) items.push("业务摘要");
  if (!approvalProofFile.value) {
    items.push(form.combinedApprovalAndPaymentProof ? "签批与付款合并单据" : "线下已签批依据");
  }
  if (!form.combinedApprovalAndPaymentProof && !paymentVoucherFile.value) {
    items.push("实际付款凭证");
  }
  if (selectedAccount.value?.requiresPasswordOnSubmit && !isResubmit.value && !form.confirmationPassword.trim()) {
    items.push("本人当前密码");
  }
  return items;
});

const primaryActionLabel = computed(() =>
  isDraftEdit.value
    ? "重新提交"
    : isResubmit.value
      ? "保存并重新提交复核"
      : selectedAccount.value?.directConfirm
        ? "密码确认并直接生效入账"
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
  backfillLeaveGuard.resetSubmitted();
  await resetFormForNextEntry();
  formDraft.resetDraftState?.();
}

async function submit() {
  const payload = buildBackfillSubmissionPayload(true);
  if (!payload) return;

  submitting.value = true;
  try {
    const result = isResubmit.value && editId.value
      ? await resubmitOfflinePaidBackfillWithCapability(editId.value, { ...payload, expectedRevision: editRevision.value })
      : await createOfflinePaidBackfillWithCapability(payload);

    form.confirmationPassword = "";
    if (!isResubmit.value) {
      await formDraft.consumeDraft();
    } else {
      broadcastWorkItemsMutated(auth.user?.id, `/offline-paid-backfills/${result.id}/resubmissions`);
    }
    const confirmed = result.status === "confirmed";
    toastSuccess(
      confirmed
        ? `补录单据 ${result.code} 已直接生效入账`
        : `补录单据 ${result.code} 已提交，等待财务主管复核`
    );
    backfillLeaveGuard.markSubmitted();
    const businessTypeLabel =
      businessTypeOptions.find(opt => opt.value === form.businessType)?.label ?? "线下已付补录";
    const projectName =
      options.value?.projects.find(p => p.id === form.projectId)?.name ?? "公司日常";
    const payeeName =
      form.businessType === "employee_loan"
        ? (form.loanBorrowerMode === "system_user"
          ? (options.value?.employees.find(u => u.id === form.loanBorrowerUserId)?.name ?? "")
          : form.loanBorrowerName.trim())
        : form.payeeName.trim();
    submittedResult.value = {
      code: result.code,
      statusLabel: confirmed ? "已生效" : "待财务复核",
      statusTone: confirmed ? "success" : "primary",
      title: confirmed ? "线下已付补录单已直接生效" : "线下已付补录单已提交复核",
      subtitle: confirmed
        ? "补录单据已直接生效入账，资金余额与费用/暂支台账已同步更新。"
        : "补录单据已提交财务主管复核，复核确认后正式生效入账；您可在详情页跟进进度。",
      amountCents: payload.paidAmountCents,
      businessTypeLabel,
      scopeLabel: [selectedAccount.value?.name, projectName].filter(Boolean).join(" · "),
      payeeLabel: form.businessType === "employee_loan" ? "借款人" : "收款方",
      payeeName,
      approvalRoute: confirmed ? [] : ["制单提交", "财务主管复核确认"],
      smsTimingHint: confirmed
        ? "本补录单已直接生效入账，无需等待审批短信通知；可点击下方「查看单据详情」查阅归档凭据。"
        : "本补录单已进入待财务主管复核队列，财务主管可在资金账户与费用工作台办理复核；可点击下方「查看单据详情」查看进度。",
      detailPath: `/线下已付补录/${encodeURIComponent(result.id)}`
    };
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "补录提交失败，请核对信息后重试");
  } finally {
    submitting.value = false;
  }
}

function goBack() {
  if (typeof route.query.account === "string") {
    void router.push("/资金账户");
    return;
  }
  void router.push("/费用与报销工作台");
}

onMounted(async () => {
  loading.value = true;
  loadError.value = "";
  try {
    const loadedOptions = await fetchOfflinePaidBackfillOptions();
    options.value = loadedOptions;

    if (editId.value) {
      const detail = await fetchOfflinePaidBackfillDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      editStatus.value = detail.status;
      form.businessType = detail.businessType;
      form.scopeKey = detail.scopeKey;
      form.openingTreatment = detail.openingTreatment;
      form.paidOn = detail.paidOn;
      if (
        selectedAccount.value &&
        form.paidOn &&
        form.paidOn > selectedAccount.value.asOfDate &&
        selectedAccount.value.allowedOpeningTreatments.includes("post_opening_deduct")
      ) {
        form.openingTreatment = "post_opening_deduct";
      }
      form.paidAmountYuan = detail.paidAmountYuan;
      form.bankFeeYuan = detail.plannedBankFeeCents
        ? centsTextToInputYuanText(detail.plannedBankFeeCents)
        : "";
      form.projectId = detail.projectId ?? "";
      form.expenseCategory = detail.expenseCategory ?? "";
      form.costCategoryCode = detail.costCategoryCode ?? "";
      form.payeeName = detail.payeeName;
      form.loanBorrowerUserId = detail.loanBorrowerUserId ?? "";
      form.loanBorrowerName =
        detail.loanBorrowerName ??
        (detail.businessType === "employee_loan" && !detail.loanBorrowerUserId ? detail.payeeName : "");
      form.loanBorrowerPhone = detail.loanBorrowerPhone ?? "";
      form.loanBorrowerMode =
        detail.businessType === "employee_loan" && !detail.loanBorrowerUserId
          ? "no_account"
          : "system_user";
      form.loanOffsetStatus = detail.loanOffsetStatus ?? "none";
      form.loanOffsetAmountYuan = detail.loanOffsetAmountCents !== "0" ? detail.loanOffsetAmountYuan : "";
      form.loanRepaidAmountYuan = detail.loanRepaidAmountCents !== "0" ? detail.loanRepaidAmountYuan : "";
      form.summary = detail.summary;
      form.reason = detail.reason;
      form.offlineDocumentNo = detail.offlineDocumentNo ?? "";
      form.note = detail.note ?? "";
      form.combinedApprovalAndPaymentProof = detail.combinedApprovalAndPaymentProof;
      approvalProofFile.value = detail.approvalProofFile;
      paymentVoucherFile.value = detail.paymentVoucherFile;
      invoiceFile.value = detail.invoiceFile;
      repaymentVoucherFile.value = detail.repaymentVoucherFile;
      const savedAllocs = detail.allocations?.length
        ? detail.allocations
        : (detail.plannedSourceAllocations ?? []);
      for (const alloc of savedAllocs) {
        allocationInputs[alloc.sourceBatchId] = centsTextToInputYuanText(alloc.amountCents);
      }
      if (detail.openingTreatment === "post_opening_deduct" && savedAllocs.length > 0) {
        manualSourceMode.value = true;
      }
    } else {
      const queryDraftId = readSingleRouteQuery(route.query, "draftId");
      if (queryDraftId) {
        await formDraft.restoreFromDraftId(queryDraftId);
      } else {
        const preferredAccount = typeof route.query.account === "string" ? route.query.account : "";
        const matched = loadedOptions.accounts.find(a => a.scopeKey === preferredAccount);
        form.scopeKey = matched?.scopeKey ?? loadedOptions.accounts[0]?.scopeKey ?? "";
        if (selectedAccount.value && !selectedAccount.value.allowedOpeningTreatments.includes("post_opening_deduct")) {
          form.openingTreatment = "included_in_opening";
        }
        syncSingleEligibleSource();
        formDraft.markBaseline();
      }
    }
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "加载补录页面失败");
  } finally {
    loading.value = false;
    initialBackfillSignature.value = currentBackfillSignature.value;
    backfillLeaveGuard.resetSubmitted();
  }
});

const currentBackfillSignature = computed(() =>
  JSON.stringify({
    businessType: form.businessType,
    scopeKey: form.scopeKey,
    openingTreatment: form.openingTreatment,
    paidOn: form.paidOn,
    paidAmountYuan: form.paidAmountYuan,
    projectId: form.projectId,
    expenseCategory: form.expenseCategory,
    payeeName: form.payeeName,
    loanBorrowerMode: form.loanBorrowerMode,
    loanBorrowerUserId: form.loanBorrowerUserId,
    loanBorrowerName: form.loanBorrowerName,
    loanBorrowerPhone: form.loanBorrowerPhone,
    summary: form.summary,
    reason: form.reason,
    offlineDocumentNo: form.offlineDocumentNo,
    note: form.note,
    approvalProofId: approvalProofFile.value?.id ?? "",
    paymentVoucherId: paymentVoucherFile.value?.id ?? "",
    invoiceId: invoiceFile.value?.id ?? "",
    repaymentVoucherId: repaymentVoucherFile.value?.id ?? ""
  })
);
watch(
  () => readSingleRouteQuery(route.query, "draftId"),
  (queryDraftId) => {
    if (loading.value || isResubmit.value || !queryDraftId) return;
    if (queryDraftId === formDraft.draftId.value) return;
    void formDraft.restoreFromDraftId(queryDraftId);
  }
);

const backfillLeaveGuard = useUnsavedChangesGuard({
  isDirty: computed(
    () =>
      isResubmit.value &&
      !loading.value &&
      Boolean(initialBackfillSignature.value) &&
      currentBackfillSignature.value !== initialBackfillSignature.value
  ),
  message: "当前线下已付补录单有尚未提交的内容，离开后已填写的信息将丢失，确定要离开吗？"
});
</script>

<template>
  <JgActionPageShell
    :title="isDraftEdit ? '编辑线下已付补录草稿' : isResubmit ? '修改并重新提交线下已付补录单' : '补录线下已审批已付款单据'"
    subtitle="适用于已完成线下签批并已实际付款的无合同费用报销、零星支出与员工暂支备用金；正式合同付款请仍走合同与结算付款链路。"
    :business-code="submittedResult ? submittedResult.code : editCode"
    :status-label="submittedResult ? submittedResult.statusLabel : ''"
    :status-tone="submittedResult ? submittedResult.statusTone : 'default'"
    :back-label="typeof route.query.account === 'string' ? '返回资金账户' : '返回费用与报销'"
    :busy="submitting || savingEntityDraft"
    :sticky-footer="!submittedResult && !loading && !loadError && Boolean(options?.canCreate)"
    @back="goBack"
  >
    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-cents="submittedResult.amountCents"
      amount-label="实际付款金额"
      :business-type-label="submittedResult.businessTypeLabel"
      :scope-label="submittedResult.scopeLabel"
      :payee-label="submittedResult.payeeLabel"
      :payee-name="submittedResult.payeeName"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续补录"
      :show-create-another="!isResubmit"
      :secondary-action-label="typeof route.query.account === 'string' ? '返回资金账户' : '返回费用与报销工作台'"
      :secondary-action-to="backLedgerPath"
      @create-another="handleCreateAnother"
    />

    <template v-else>
    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    />
    <t-alert
      v-else-if="!loading && options && !options.canCreate"
      theme="warning"
      message="当前岗位无可办理的已核对资金账户，请先在「资金账户」完成期初余额登记或联系财务确认岗位权限。"
    />

    <div
      v-else-if="!loading && options"
      class="backfill-form"
    >
      <JgFormDraftBar
        v-if="!isResubmit"
        :draft="formDraft"
        :disabled="submitting || uploadingSlot !== null"
      >
        <template #actions>
          <t-button
            size="small"
            variant="outline"
            :loading="formDraft.status.value === 'saving'"
            :disabled="submitting || uploadingSlot !== null || formDraft.status.value === 'conflict'"
            @click="handleSaveDraftAndStartNext"
          >
            存稿并录下一笔
          </t-button>
        </template>
      </JgFormDraftBar>
      <t-alert
        v-if="draftRecheckWarnings.length"
        theme="warning"
        title="草稿恢复后已按最新账户核对日与资金来源池余额复检，请核对后再提交"
        :message="draftRecheckWarnings.join('；')"
      />
      <section class="jg-surface-panel backfill-section">
        <h3>1. 业务类型与付款账户</h3>
        <t-form
          label-align="top"
          :disabled="submitting"
        >
          <t-form-item
            label="无合同业务类型"
            required-mark
          >
            <t-radio-group v-model="form.businessType">
              <t-radio
                v-for="item in businessTypeOptions"
                :key="item.value"
                :value="item.value"
              >
                {{ item.label }}
              </t-radio>
            </t-radio-group>
          </t-form-item>

          <div class="backfill-grid">
            <t-form-item
              label="实际付款账户"
              required-mark
            >
              <t-select
                v-model="form.scopeKey"
                :options="options.accounts.map(a => ({ label: `${a.name}（最近余额核对日 ${a.asOfDate} · 余额 ${formatLedgerMoney(a.balanceYuan)}）`, value: a.scopeKey }))"
                placeholder="请选择付款账户"
              />
            </t-form-item>

            <t-form-item
              label="实际付款日期"
              required-mark
            >
              <t-date-picker
                v-model="form.paidOn"
                value-type="YYYY-MM-DD"
                placeholder="选择实际付款日期"
              />
            </t-form-item>
          </div>

          <t-form-item
            label="余额归属与扣减口径"
            required-mark
          >
            <t-radio-group v-model="form.openingTreatment">
              <t-radio
                value="post_opening_deduct"
                :disabled="postOpeningDeductDisabled"
              >
                最近余额核对之后实付（扣减当前账户余额，记入变动流水）
              </t-radio>
              <t-radio
                value="included_in_opening"
                :disabled="includedInOpeningDisabled"
              >
                已含在当前核对余额内（仅补录归档与成本/暂支，绝不重复扣减当前余额）
              </t-radio>
            </t-radio-group>
          </t-form-item>

          <t-alert
            v-if="selectedAccount && isAfterOpeningDate && !canDeductCurrentBalance"
            theme="error"
            :message="`付款日期（${form.paidOn}）晚于该账户最近余额核对日（${selectedAccount.asOfDate}），不可选择「已含在当前核对余额内（不动余额）」；核对后扣减公共现金实时余额须由当前现金保管人（综合部主管）本人办理。`"
          />
          <t-alert
            v-else-if="selectedAccount && !canDeductCurrentBalance"
            theme="info"
            message="出纳可协助补录公共现金「已含在当前核对余额内」的历史单据（提交后由财务主管复核生效）；核对后扣减公共现金实时余额须由当前现金保管人（综合部主管）本人办理。"
          />
          <t-alert
            v-else-if="isAfterOpeningDate"
            theme="info"
            :message="`付款日期（${form.paidOn}）晚于该账户最近余额核对日（${selectedAccount?.asOfDate}），该笔支出尚未含在当前核对余额内，系统已禁用「不动余额」并锁定为「最近余额核对之后实付（扣减当前账户余额）」。`"
          />
          <t-alert
            v-else-if="isSameDayAsOpening"
            theme="warning"
            :message="`付款日期与该账户最近余额核对日（${selectedAccount?.asOfDate}，期初或最近一次核对）为同一天：若核对余额时尚未扣除此笔支出，请选择「最近余额核对之后实付」；若已包含在当前核对余额内，请选择「已含在当前核对余额内」。`"
          />
          <t-alert
            v-else-if="isBeforeOpeningDate"
            theme="info"
            :message="`付款日期早于该账户最近余额核对日（${selectedAccount?.asOfDate}），系统已自动锁定为「已含在当前核对余额内（不重复扣减当前余额）」。`"
          />
        </t-form>
      </section>

      <section class="jg-surface-panel backfill-section">
        <h3>2. 金额、归属项目与业务事由</h3>
        <t-form
          label-align="top"
          :disabled="submitting"
        >
          <div class="backfill-grid">
            <t-form-item
              label="实际付款金额（元）"
              required-mark
            >
              <JgMoneyInput
                v-model="form.paidAmountYuan"
                unit="yuan"
                required
                placeholder="例如：5481.00"
              />
            </t-form-item>

            <t-form-item label="费用归属项目（不选则归属公司日常）">
              <t-select
                v-model="form.projectId"
                clearable
                filterable
                :options="[{ label: '公司日常（不归属具体项目）', value: '' }, ...options.projects.map(p => ({ label: `${p.code} · ${p.name}`, value: p.id }))]"
                placeholder="选择归属项目或公司日常"
              />
            </t-form-item>

            <t-form-item label="费用分类（用于成本归类）">
              <t-select
                v-model="form.expenseCategory"
                clearable
                :options="options.expenseCategories.map(item => ({ label: item.label, value: item.label }))"
                placeholder="选择费用分类"
              />
            </t-form-item>

            <t-form-item
              v-if="form.businessType === 'employee_loan'"
              label="借款人类型"
              required-mark
            >
              <t-radio-group v-model="form.loanBorrowerMode">
                <t-radio value="system_user">
                  系统内员工
                </t-radio>
                <t-radio value="no_account">
                  非系统内人员
                </t-radio>
              </t-radio-group>
            </t-form-item>
            <t-form-item
              v-else
              label="收款方（收款人或供应商名称）"
              required-mark
            >
              <t-input
                v-model="form.payeeName"
                placeholder="例如：张三 / XX建材店"
              />
            </t-form-item>
          </div>

          <div
            v-if="form.businessType === 'employee_loan'"
            class="backfill-grid"
          >
            <t-form-item
              v-if="form.loanBorrowerMode === 'system_user'"
              label="借款员工"
              required-mark
            >
              <t-select
                v-model="form.loanBorrowerUserId"
                filterable
                :options="options.employees.map(u => ({ label: u.name, value: u.id }))"
                placeholder="请选择借款员工"
              />
            </t-form-item>
            <template v-else>
              <t-form-item
                label="借款人姓名"
                required-mark
              >
                <t-auto-complete
                  v-model="form.loanBorrowerName"
                  :options="externalLoanBorrowerOptions"
                  :filter="filterExternalLoanBorrowerOption"
                  highlight-keyword
                  clearable
                  placeholder="可从已有非系统内借款人选择，或直接输入新姓名"
                  @select="handleSelectExternalLoanBorrower"
                />
              </t-form-item>
              <t-form-item label="联系电话（选填）">
                <t-input
                  v-model="form.loanBorrowerPhone"
                  placeholder="选填，便于财务核对联系"
                />
              </t-form-item>
            </template>
          </div>

          <t-alert
            v-if="sameNameSystemEmployee"
            theme="warning"
            :message="`系统内已有同名员工「${sameNameSystemEmployee.name}」，如系本人请改选「系统内员工」，以免与员工账号分开挂账。`"
          />

          <BankFeeOptionalField
            v-model="form.bankFeeYuan"
            :visible="selectedAccount?.kind === 'company'"
            :disabled="submitting"
            hint="随单银行手续费自动继承本补录单余额口径（核对日前已含期初亦不动余额，核对日后实扣则随补录单确认扣减对公户余额），整单冲销作废时同步联动冲销。"
          />

          <div
            v-if="form.businessType === 'employee_loan'"
            class="backfill-loan-box"
          >
            <t-form-item
              label="员工暂支冲抵状态"
              required-mark
            >
              <t-radio-group v-model="form.loanOffsetStatus">
                <t-radio
                  v-for="opt in loanOffsetOptions"
                  :key="opt.value"
                  :value="opt.value"
                >
                  {{ opt.label }}
                </t-radio>
              </t-radio-group>
            </t-form-item>

            <div
              v-if="form.loanOffsetStatus === 'partial'"
              class="backfill-grid"
            >
              <t-form-item label="已开发票冲抵金额（元，计入成本）">
                <JgMoneyInput
                  v-model="form.loanOffsetAmountYuan"
                  unit="yuan"
                  placeholder="例如：3000.00"
                />
              </t-form-item>
              <t-form-item
                v-if="form.openingTreatment === 'included_in_opening'"
                label="已退回现金金额（元，仅历史已含核对余额内单据填写）"
              >
                <JgMoneyInput
                  v-model="form.loanRepaidAmountYuan"
                  unit="yuan"
                  placeholder="例如：500.00"
                />
              </t-form-item>
            </div>
            <t-alert
              v-if="form.loanOffsetStatus === 'partial' && form.openingTreatment === 'post_opening_deduct'"
              theme="info"
              message="核对后扣减当前余额的暂支单若员工已退回现金，请先按原借支金额补录挂账，再通过「暂支余款退回」单独登记现金入账，确保实盘余额与一出一进流水严格一致。"
            />

            <p class="backfill-loan-summary">
              <span>已发票冲抵入成本：<strong>¥{{ centsTextToYuanText(loanOffsetCents.toString()) }}</strong></span>
              <span>已退回：<strong>¥{{ centsTextToYuanText(loanRepaidCents.toString()) }}</strong></span>
              <span>挂入员工个人暂支余额：<strong>¥{{ centsTextToYuanText(remainingLoanCents.toString()) }}</strong></span>
            </p>
          </div>

          <div class="backfill-grid">
            <t-form-item
              label="业务摘要（直接呈现在资金明细账）"
              required-mark
            >
              <t-input
                v-model="form.summary"
                placeholder="例如：项目部临时办公与维修费用报销"
              />
            </t-form-item>

            <t-form-item label="线下原始单号（选填）">
              <t-input
                v-model="form.offlineDocumentNo"
                placeholder="例如：纸质报销单编号或凭证号"
              />
            </t-form-item>
          </div>

          <t-form-item label="付款原因 / 补充说明（选填，不填则默认沿用业务摘要）">
            <t-textarea
              v-model="form.reason"
              placeholder="选填：需要补充交代线下签批人、背景或特殊情况时填写；留空则自动沿用上方业务摘要"
            />
          </t-form-item>

          <t-form-item label="补充备注（选填）">
            <t-textarea
              v-model="form.note"
              placeholder="其他需要留痕说明的情况"
            />
          </t-form-item>
        </t-form>
      </section>

      <section
        v-if="form.openingTreatment === 'post_opening_deduct' && selectedAccount"
        class="jg-surface-panel backfill-section"
      >
        <h3>3. 扣减资金来源</h3>
        <FundSourceAutoPoolFieldset
          v-model:manual-mode="manualSourceMode"
          v-model:allocations="backfillAllocationsModel"
          :account-kind="selectedAccount.kind"
          :account-name="selectedAccount.name"
          :available-balance-yuan="selectedAccount.balanceYuan"
          :sources="backfillAutoPoolSources"
          unit="yuan"
          :disabled="submitting"
        >
          <template #manual-footer>
            <p class="backfill-hint">
              已分配合计：<strong>¥{{ centsTextToYuanText(totalAllocatedCents.toString()) }}</strong> / 实付金额：<strong>¥{{ centsTextToYuanText((paidAmountCents ?? 0n).toString()) }}</strong>
            </p>
          </template>
        </FundSourceAutoPoolFieldset>
      </section>

      <section class="jg-surface-panel backfill-section">
        <h3>{{ form.openingTreatment === 'post_opening_deduct' ? '4' : '3' }}. 线下签批与付款凭据</h3>
        <t-checkbox v-model="form.combinedApprovalAndPaymentProof">
          签批与付款/领款在同一张单据上（合并上传 1 份扫描件/照片即可，无需重复传图）
        </t-checkbox>

        <div class="backfill-upload-grid">
          <div class="backfill-upload-card">
            <div class="backfill-upload-head">
              <strong>{{ form.combinedApprovalAndPaymentProof ? '线下签批与付款/领款合并单据（必填）' : '线下已签批依据（必填）' }}</strong>
              <span>纸质签批单照片、PDF 或微信审批截图</span>
            </div>
            <p
              v-if="approvalProofFile"
              class="backfill-file-name"
            >
              已上传：{{ approvalProofFile.originalName }}
            </p>
            <DurableFilePicker
              ref="approvalPickerRef"
              :model-value="stagedFilesBySlot.approval"
              :owner="auth.user?.id || 'offline-backfill'"
              :scope="`${backfillScopePrefix}:approval`"
              accept=".pdf,.png,.jpg,.jpeg,.webp"
              :limit-bytes="20 * 1024 * 1024"
              :disabled="uploadingSlot !== null || submitting"
              :run-mutation="runAttachmentMutation"
              @update:model-value="(files) => void handleSlotFilesChange('approval', files)"
            />
          </div>

          <div
            v-if="!form.combinedApprovalAndPaymentProof"
            class="backfill-upload-card"
          >
            <div class="backfill-upload-head">
              <strong>实际付款凭证（必填）</strong>
              <span>现金领款签收单或银行/微信转账截图</span>
            </div>
            <p
              v-if="paymentVoucherFile"
              class="backfill-file-name"
            >
              已上传：{{ paymentVoucherFile.originalName }}
            </p>
            <DurableFilePicker
              ref="paymentPickerRef"
              :model-value="stagedFilesBySlot.payment"
              :owner="auth.user?.id || 'offline-backfill'"
              :scope="`${backfillScopePrefix}:payment`"
              accept=".pdf,.png,.jpg,.jpeg,.webp"
              :limit-bytes="20 * 1024 * 1024"
              :disabled="uploadingSlot !== null || submitting"
              :run-mutation="runAttachmentMutation"
              @update:model-value="(files) => void handleSlotFilesChange('payment', files)"
            />
          </div>

          <div class="backfill-upload-card">
            <div class="backfill-upload-head">
              <strong>{{ form.businessType === 'employee_loan' && loanOffsetCents > 0n ? '发票与冲抵凭据（必填）' : '发票附件（选填）' }}</strong>
              <span>如已开具发票或完成暂支冲抵请一并归档</span>
            </div>
            <p
              v-if="invoiceFile"
              class="backfill-file-name"
            >
              已上传：{{ invoiceFile.originalName }}
            </p>
            <DurableFilePicker
              ref="invoicePickerRef"
              :model-value="stagedFilesBySlot.invoice"
              :owner="auth.user?.id || 'offline-backfill'"
              :scope="`${backfillScopePrefix}:invoice`"
              accept=".pdf,.png,.jpg,.jpeg,.webp"
              :limit-bytes="20 * 1024 * 1024"
              :disabled="uploadingSlot !== null || submitting"
              :run-mutation="runAttachmentMutation"
              @update:model-value="(files) => void handleSlotFilesChange('invoice', files)"
            />
          </div>

          <div
            v-if="form.businessType === 'employee_loan' && form.loanOffsetStatus === 'partial' && form.openingTreatment === 'included_in_opening'"
            class="backfill-upload-card"
          >
            <div class="backfill-upload-head">
              <strong>退回现金凭据（选填）</strong>
              <span>如员工已退回部分现金，可一并上传收据或转账截图</span>
            </div>
            <p
              v-if="repaymentVoucherFile"
              class="backfill-file-name"
            >
              已上传：{{ repaymentVoucherFile.originalName }}
            </p>
            <DurableFilePicker
              ref="repaymentPickerRef"
              :model-value="stagedFilesBySlot.repayment"
              :owner="auth.user?.id || 'offline-backfill'"
              :scope="`${backfillScopePrefix}:repayment`"
              accept=".pdf,.png,.jpg,.jpeg,.webp"
              :limit-bytes="20 * 1024 * 1024"
              :disabled="uploadingSlot !== null || submitting"
              :run-mutation="runAttachmentMutation"
              @update:model-value="(files) => void handleSlotFilesChange('repayment', files)"
            />
          </div>
        </div>
      </section>

      <section
        v-if="selectedAccount?.requiresPasswordOnSubmit && !isResubmit"
        class="jg-surface-panel backfill-section"
      >
        <h3>{{ form.openingTreatment === 'post_opening_deduct' ? '5' : '4' }}. 公共现金保管人密码二次确认</h3>
        <t-alert
          theme="info"
          message="公共现金补录由当前具名保管人（综合部主管）上传凭据并核验本人密码后直接生效入账，同步写入审计日志供财务事后查账；如发现录错，可在详情页执行「冲销作废」。"
        />
        <t-form
          label-align="top"
          :disabled="submitting"
        >
          <t-form-item
            label="本人当前密码"
            required-mark
          >
            <t-input
              v-model="form.confirmationPassword"
              type="password"
              placeholder="请输入本人当前登录密码"
            />
          </t-form-item>
        </t-form>
      </section>

      <t-alert
        v-else-if="selectedAccount"
        theme="info"
        message="提交后该补录单据将进入「待财务主管复核」状态，复核确认后正式生效入账（公司账扣减余额 / 历史单据归档入成本或挂账暂支）。"
      />

      <t-alert
        v-if="submitError"
        theme="error"
        :message="submitError"
      />
    </div>
    </template>

    <template
      v-if="!submittedResult && !loading && !loadError && Boolean(options?.canCreate)"
      #footer
    >
      <JgFormActionBar
        :missing-count="missingRequiredItems.length"
        :missing-items="missingRequiredItems"
        :amount-cents="paidAmountCents ? paidAmountCents.toString() : undefined"
        amount-label="实付金额"
        cancel-label="取消返回"
        draft-label="保存草稿"
        :show-draft="!isResubmit || isDraftEdit"
        :primary-label="primaryActionLabel"
        :busy="submitting || savingEntityDraft"
        :draft-loading="isDraftEdit ? savingEntityDraft : formDraft.status.value === 'saving'"
        :primary-loading="submitting"
        :draft-disabled="uploadingSlot !== null || savingEntityDraft || (!isResubmit && formDraft.status.value === 'conflict')"
        :primary-disabled="uploadingSlot !== null || savingEntityDraft"
        :data-testid="isDraftEdit ? 'offline-backfill-save-draft-btn' : 'offline-backfill-action-bar'"
        @cancel="goBack"
        @save-draft="handleActionBarSaveDraft"
        @submit="submit"
      />
    </template>
  </JgActionPageShell>
</template>

<style scoped>
.backfill-form {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.backfill-section {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-lg);
}

.backfill-section h3 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.backfill-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
  gap: var(--jg-space-md);
}

.backfill-hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.backfill-loan-box {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.backfill-loan-summary {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.backfill-loan-summary strong {
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.backfill-sources {
  display: grid;
  gap: var(--jg-space-sm);
}

.backfill-source-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-subtle);
}

.backfill-source-info {
  display: grid;
  gap: 2px;
}

.backfill-source-info strong {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.backfill-source-info span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.backfill-source-input {
  width: 200px;
}

.backfill-upload-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: var(--jg-space-md);
}

.backfill-upload-card {
  display: grid;
  gap: var(--jg-space-xs);
  align-content: start;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-subtle);
}

.backfill-upload-head {
  display: grid;
  gap: 2px;
}

.backfill-upload-head strong {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.backfill-upload-head span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.backfill-file-name {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-success);
  overflow-wrap: anywhere;
}

.backfill-file-picker {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: var(--jg-space-xs) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-brand);
  border-radius: var(--jg-radius-control);
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-meta);
  cursor: pointer;
  width: fit-content;
}

.backfill-file-picker input {
  display: none;
}

:deep(.t-date-picker) {
  width: 100%;
}

@media (max-width: 767px) {
  .backfill-source-input {
    width: 100%;
  }
}
</style>
