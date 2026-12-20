<script setup lang="ts">
import {
  BANK_FEE_CATEGORIES,
  BANK_FEE_CATEGORY_LABELS,
  BANK_FEE_COST_ATTRIBUTION_LABEL,
  bankFeeCentsToPlainYuan,
  chinaDateOnly,
  parseBankFeeAmountYuanToCents,
  type BankFeeCategory,
  type BankFeeOpeningTreatment
} from "@jiangkong/shared-domain";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import {
  fetchBankFeeDetail,
  fetchBankFeeOptions,
  registerBankFee,
  resubmitBankFee,
  uploadBankFeeEvidenceFile,
  type BankFeeEvidenceFile,
  type BankFeeOptionsResponse
} from "../../api/bank-fee.api";
import { formatUnknownApiError } from "../../api/error-message";
import { fetchFundAccount } from "../../api/fund-account.api";
import { useAuthStore } from "../../auth/auth.store";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import { toastSuccess } from "../../lib/feedback-toast";
import { vInputMode } from "../../lib/input-mode";
import { formatMoneyInputRmbHint } from "../../lib/rmb-uppercase";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import {
  bankFeeAllocationTierLabel,
  buildManualInputsFromPlan,
  computeStandaloneBankFeePreview,
  eligibleManualBankFeeSources,
  formatBankFeeSourceBatchLabel
} from "./bank-fee.helpers";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";
import {
  useFundAccountOpeningTreatment,
  type FundAccountOpeningContext
} from "./useFundAccountOpeningTreatment";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const evidencePickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const stagedEvidenceFiles = ref<UploadFile[]>([]);
const evidencePickerScope = `bank-fee:${crypto.randomUUID()}`;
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
const returnReasonBanner = ref("");
const options = ref<BankFeeOptionsResponse | null>(null);
const evidenceFile = ref<BankFeeEvidenceFile | null>(null);
const manualAdjustOpen = ref(false);
const manualAllocationInputs = reactive<Record<string, string>>({});

const form = reactive({
  scopeKey: "",
  occurredOn: chinaDateOnly(),
  openingTreatment: "post_opening_deduct" as BankFeeOpeningTreatment,
  feeCategory: "account_management_fee" as BankFeeCategory,
  amountYuan: "",
  evidenceReference: "",
  note: "",
  confirmationPassword: "",
  idempotencyKey: crypto.randomUUID()
});

const initialFormState = ref("");
function serializeFormState(): string {
  return JSON.stringify({
    scopeKey: form.scopeKey,
    occurredOn: form.occurredOn,
    openingTreatment: form.openingTreatment,
    feeCategory: form.feeCategory,
    amountYuan: form.amountYuan,
    evidenceReference: form.evidenceReference,
    note: form.note,
    evidenceFileId: evidenceFile.value?.id ?? null
  });
}

const hasUnsavedChanges = computed(
  () =>
    !loading.value &&
    Boolean(initialFormState.value) &&
    serializeFormState() !== initialFormState.value
);
const unsavedGuard = useUnsavedChangesGuard({ isDirty: hasUnsavedChanges });

const accountOptions = computed(() =>
  (options.value?.accounts ?? []).map((acc) => ({
    label: acc.currentRegistrationId
      ? `${acc.companyName}（最近核对 ${acc.anchorAsOfDate}）`
      : `${acc.companyName}（尚未建立期初余额）`,
    value: acc.scopeKey
  }))
);

const selectedAccountMeta = computed(
  () => options.value?.accounts.find((item) => item.scopeKey === form.scopeKey) ?? null
);

const accountMissingOpening = computed(
  () => Boolean(selectedAccountMeta.value && !selectedAccountMeta.value.currentRegistrationId)
);

const selectedAccount = computed<FundAccountOpeningContext | null>(() => {
  const acc = selectedAccountMeta.value;
  if (!acc || !acc.currentRegistrationId) return null;
  return {
    asOfDate: acc.anchorAsOfDate,
    balanceYuan: acc.currentBalanceKnown ? acc.currentBalanceYuan : null,
    pendingReview: acc.hasPendingCorrection,
    allowedOpeningTreatments: acc.governance.allowedOpeningTreatments,
    canRegisterPostOpening: acc.governance.canRegisterPostOpening,
    canRegisterHistorical: acc.governance.canRegisterHistorical,
    directConfirmForHistorical: acc.governance.directConfirmForHistorical,
    requiresPasswordForHistorical: acc.governance.requiresPasswordForHistorical
  };
});

const occurredOnRef = computed({
  get: () => form.occurredOn,
  set: (value: string) => {
    form.occurredOn = value;
  }
});

const openingTreatmentRef = computed({
  get: () => form.openingTreatment,
  set: (value: BankFeeOpeningTreatment) => {
    form.openingTreatment = value;
  }
});

const openingPolicy = useFundAccountOpeningTreatment({
  account: selectedAccount,
  receivedOn: occurredOnRef,
  openingTreatment: openingTreatmentRef,
  isResubmit,
  receiptLabel: "银行扣费",
  direction: "deduct"
});

const futureDateError = computed(() => {
  const trimmed = form.occurredOn?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) return "";
  const today = chinaDateOnly();
  return trimmed > today ? `扣费日期（${trimmed}）不能晚于今日（${today}）` : "";
});

const categoryOptions = computed(() =>
  options.value?.feeCategories?.length
    ? options.value.feeCategories
    : BANK_FEE_CATEGORIES.map((value) => ({
        value,
        label: BANK_FEE_CATEGORY_LABELS[value]
      }))
);

const costAttributionLabel = computed(
  () => options.value?.costAttributionLabel || BANK_FEE_COST_ATTRIBUTION_LABEL
);

const amountRmbHint = computed(() => formatMoneyInputRmbHint(form.amountYuan));

const isPostOpeningDeduct = computed(
  () => !isResubmit.value && form.openingTreatment === "post_opening_deduct"
);

const sourceProjectNameById = computed(() => {
  const map = new Map<string, string | null>();
  for (const source of selectedAccountMeta.value?.sources ?? []) {
    map.set(source.id, source.projectName);
  }
  return map;
});

const eligibleManualSources = computed(() =>
  eligibleManualBankFeeSources(selectedAccountMeta.value)
);

const autoAllocationPreview = computed(() => {
  if (!isPostOpeningDeduct.value || accountMissingOpening.value) {
    return { plan: null, error: "" };
  }
  return computeStandaloneBankFeePreview({
    account: selectedAccountMeta.value,
    amountYuan: form.amountYuan,
    manualMode: false,
    manualInputs: {}
  });
});

const activeAllocationPreview = computed(() => {
  if (!isPostOpeningDeduct.value || accountMissingOpening.value) {
    return { plan: null, error: "" };
  }
  if (!manualAdjustOpen.value) {
    return autoAllocationPreview.value;
  }
  return computeStandaloneBankFeePreview({
    account: selectedAccountMeta.value,
    amountYuan: form.amountYuan,
    manualMode: true,
    manualInputs: manualAllocationInputs
  });
});

function clearManualInputs() {
  for (const key of Object.keys(manualAllocationInputs)) {
    delete manualAllocationInputs[key];
  }
}

function toggleManualAdjust() {
  if (!manualAdjustOpen.value) {
    clearManualInputs();
    if (autoAllocationPreview.value.plan) {
      Object.assign(
        manualAllocationInputs,
        buildManualInputsFromPlan(autoAllocationPreview.value.plan.allocations)
      );
    }
    manualAdjustOpen.value = true;
    return;
  }
  manualAdjustOpen.value = false;
  clearManualInputs();
}

function resetManualToAuto() {
  clearManualInputs();
  if (autoAllocationPreview.value.plan) {
    Object.assign(
      manualAllocationInputs,
      buildManualInputsFromPlan(autoAllocationPreview.value.plan.allocations)
    );
  }
}

watch(
  () => form.scopeKey,
  () => {
    manualAdjustOpen.value = false;
    clearManualInputs();
  }
);

watch(isPostOpeningDeduct, (deducting) => {
  if (!deducting) {
    manualAdjustOpen.value = false;
    clearManualInputs();
  }
});

async function uploadBankFeeEvidenceWithCapability(
  scopeKey: string,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchFundAccount(scopeKey);
  const operationAllowed = capability.canRegisterBankFee;
  if (!operationAllowed) throw new Error("当前岗位无权上传银行扣费凭证");
  return uploadBankFeeEvidenceFile(file, idempotencyKey);
}

async function registerBankFeeWithCapability(
  payload: Parameters<typeof registerBankFee>[0]
) {
  const capability = await fetchFundAccount(payload.scopeKey);
  const operationAllowed = capability.canRegisterBankFee;
  if (!operationAllowed) throw new Error("当前岗位无权办理该账户银行扣费登记");
  return registerBankFee(payload);
}

async function resubmitBankFeeWithCapability(
  id: string,
  payload: Parameters<typeof resubmitBankFee>[1]
) {
  const capability = await fetchBankFeeDetail(id);
  const operationAllowed = capability.availableActions.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许修改重提");
  return resubmitBankFee(id, payload);
}

async function onEvidenceFilesChange(files: UploadFile[]) {
  stagedEvidenceFiles.value = files;
  const latest = files[files.length - 1];
  const raw = latest?.raw as (File & { uploadRequestKey?: string }) | undefined;
  if (!(raw instanceof File)) return;
  const requestKey = raw.uploadRequestKey;
  if (!form.scopeKey) {
    submitError.value = "请先选择扣费公司对公户后再上传凭证附件";
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    return;
  }
  uploading.value = true;
  submitError.value = "";
  try {
    evidenceFile.value = await uploadBankFeeEvidenceWithCapability(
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

const governanceNotice = computed(() => {
  if (isResubmit.value) {
    return "修改重提后将重新提交财务主管复核（核对日前历史补录，不动当前账户余额）。";
  }
  if (form.openingTreatment === "post_opening_deduct") {
    return "核对日后实扣按规则免复核一步生效（无金额阈值），提交后立即扣减所选公司对公户余额。";
  }
  if (openingPolicy.willDirectConfirm.value) {
    return "财务主管办理核对日前历史补录，输入本人当前密码二次确认后一步生效（不动当前账户余额）。";
  }
  return "核对日前历史补录提交后将进入待财务主管复核（不动当前账户余额），退回后可修改重提或作废放弃。";
});

async function submit() {
  submitError.value = "";
  if (!selectedAccountMeta.value) {
    submitError.value = "请选择我方公司对公资金账户";
    return;
  }
  if (accountMissingOpening.value) {
    submitError.value = "所选公司对公户尚未建立期初余额，请先完成期初余额登记后再办理银行扣费";
    return;
  }
  if (futureDateError.value) {
    submitError.value = futureDateError.value;
    return;
  }
  if (openingPolicy.datePolicyError.value) {
    submitError.value = openingPolicy.datePolicyError.value;
    return;
  }
  if (!form.feeCategory) {
    submitError.value = "请选择银行扣费费用类别";
    return;
  }

  let amountCents: bigint;
  try {
    amountCents = parseBankFeeAmountYuanToCents(form.amountYuan, "银行扣费金额");
  } catch (failure) {
    submitError.value =
      failure instanceof Error ? failure.message : "请填写正数银行扣费金额（元），最多保留两位小数";
    return;
  }

  if (!form.occurredOn) {
    submitError.value = "请选择实际扣费日期";
    return;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写银行扣费摘要或核对说明";
    return;
  }
  if (isPostOpeningDeduct.value && activeAllocationPreview.value.error) {
    submitError.value = activeAllocationPreview.value.error;
    return;
  }
  if (openingPolicy.requiresPasswordForCreate.value && !form.confirmationPassword.trim()) {
    submitError.value = "该笔历史补录将一步生效，请输入本人当前密码二次确认";
    return;
  }

  submitting.value = true;
  try {
    const normalizedYuan = bankFeeCentsToPlainYuan(amountCents);
    if (isResubmit.value && editId.value) {
      const updated = await resubmitBankFeeWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        scopeKey: form.scopeKey,
        openingTreatment: "included_in_opening",
        feeCategory: form.feeCategory,
        amountYuan: normalizedYuan,
        occurredOn: form.occurredOn,
        evidenceReference: form.evidenceReference.trim(),
        evidenceFileId: evidenceFile.value?.id ?? null,
        note: form.note.trim() || null
      });
      unsavedGuard.markSubmitted();
      toastSuccess("已修改并重新提交财务主管复核");
      await router.replace(`/资金账户/银行扣费/${encodeURIComponent(updated.id)}`);
      return;
    }

    const manualAllocationsPayload =
      isPostOpeningDeduct.value && manualAdjustOpen.value && activeAllocationPreview.value.plan
        ? activeAllocationPreview.value.plan.allocations.map((line) => ({
            sourceBatchId: line.sourceBatchId,
            amountYuan: line.amountYuan
          }))
        : undefined;

    const created = await registerBankFeeWithCapability({
      scopeKey: form.scopeKey,
      expectedRegistrationId: isPostOpeningDeduct.value
        ? selectedAccountMeta.value.currentRegistrationId
        : null,
      openingTreatment: form.openingTreatment,
      idempotencyKey: form.idempotencyKey,
      feeCategory: form.feeCategory,
      amountYuan: normalizedYuan,
      occurredOn: form.occurredOn,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null,
      ...(manualAllocationsPayload ? { feeSourceAllocations: manualAllocationsPayload } : {}),
      ...(openingPolicy.requiresPasswordForCreate.value
        ? { confirmationPassword: form.confirmationPassword }
        : {})
    });
    form.confirmationPassword = "";
    unsavedGuard.markSubmitted();
    toastSuccess(
      created.status === "pending_review"
        ? "历史银行扣费已提交财务主管复核（不动余额）"
        : created.openingTreatment === "included_in_opening"
          ? "历史银行扣费已确认生效（不动余额）"
          : "银行扣费已生效，对公户余额与资金明细账已同步更新"
    );
    await router.replace(`/资金账户/银行扣费/${encodeURIComponent(created.id)}`);
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "银行扣费提交失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}

async function initPage() {
  loading.value = true;
  loadError.value = "";
  try {
    options.value = await fetchBankFeeOptions();
    if (editId.value) {
      const detail = await fetchBankFeeDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      returnReasonBanner.value = detail.returnReason ?? "";
      form.scopeKey = detail.scopeKey;
      form.occurredOn = detail.occurredOn;
      form.openingTreatment = "included_in_opening";
      form.feeCategory = detail.feeCategory;
      form.amountYuan = detail.amountYuan;
      form.evidenceReference = detail.evidenceReference;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
    } else {
      const accounts = options.value.accounts;
      const queryScope = typeof route.query.account === "string" ? route.query.account : "";
      if (accounts.some((acc) => acc.scopeKey === queryScope)) {
        form.scopeKey = queryScope;
      } else if (accounts.length === 1) {
        form.scopeKey = accounts[0]!.scopeKey;
      }
    }
    initialFormState.value = serializeFormState();
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "银行扣费登记选项读取失败，请刷新重试");
  } finally {
    loading.value = false;
  }
}

onMounted(initPage);
</script>

<template>
  <JgActionPageShell
    :title="isResubmit ? '修改并重新提交银行扣费' : '登记银行扣费'"
    subtitle="用于记录启用中公司对公户的账户管理月费、网银/U盾年费、短信服务费、电子回单费、转账手续费补录及其他银行直接扣费（不含公共现金）。"
    :business-code="editCode"
    back-to="/资金账户"
    back-label="返回资金账户"
  >
    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    />
    <t-alert
      v-if="isResubmit && returnReasonBanner"
      theme="warning"
      :title="`财务主管退回原因：${returnReasonBanner}`"
      message="退回单仅支持按「核对日前已含期初（不重复扣余额）」修改重提；若实为核对日后实扣，请返回详情页先点「作废放弃」再新建实时扣费单。"
    />

    <div
      v-if="!loading && !loadError"
      class="bank-fee-form"
    >
      <t-alert
        v-if="!accountOptions.length"
        theme="warning"
        message="当前暂无已完成期初余额核验的启用公司对公资金账户，请先在「资金账户 → 各公司资金」完成对应公司对公户的期初余额登记与核验后再登记银行扣费（公共现金账户不支持登记银行扣费）。"
      />

      <t-card
        title="一、扣费对公账户与核对基准日口径"
        :bordered="true"
      >
        <div class="bank-fee-form__grid">
          <div class="bank-fee-form__field">
            <label>我方公司对公资金账户（必填，不含公共现金）</label>
            <t-select
              v-model="form.scopeKey"
              :options="accountOptions"
              placeholder="请选择启用中的我方公司对公户"
              :disabled="submitting"
            />
          </div>

          <div class="bank-fee-form__field">
            <label>实际扣费日期（必填，不可晚于今日）</label>
            <t-date-picker
              v-model="form.occurredOn"
              value-type="YYYY-MM-DD"
              :disabled="submitting"
            />
          </div>
        </div>

        <div
          v-if="selectedAccountMeta"
          class="bank-fee-form__anchor-bar"
        >
          <span>
            最近余额核对日：
            <strong class="jg-mono-code">{{ selectedAccountMeta.anchorAsOfDate }}</strong>
          </span>
          <span>
            当前登记余额：
            <strong class="jg-money">{{ formatLedgerMoney(selectedAccountMeta.currentBalanceYuan) }}</strong>
          </span>
          <span>
            当前可用余额：
            <strong class="jg-money">{{ formatLedgerMoney(selectedAccountMeta.availableBalanceYuan) }}</strong>
          </span>
        </div>

        <t-alert
          v-if="accountMissingOpening"
          theme="error"
          message="该对公户尚未建立期初余额，请先前往资金账户完成期初余额登记后再办理银行扣费。"
        />

        <div
          v-if="!accountMissingOpening"
          class="bank-fee-form__field"
        >
          <label>余额口径（按账户最近余额核对日系统自动核对锁定）</label>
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
            class="bank-fee-form__hint"
          >
            {{ openingPolicy.postOpeningDisabledReason.value }}
          </p>
          <p
            v-if="
              openingPolicy.includedInOpeningDisabledReason.value &&
                openingPolicy.includedInOpeningDisabledReason.value !== openingPolicy.postOpeningDisabledReason.value
            "
            class="bank-fee-form__hint"
          >
            {{ openingPolicy.includedInOpeningDisabledReason.value }}
          </p>
        </div>

        <t-alert
          v-if="futureDateError"
          theme="error"
          :message="futureDateError"
        />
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
        <t-alert
          v-if="selectedAccountMeta && !accountMissingOpening"
          theme="info"
          :message="governanceNotice"
        />
      </t-card>

      <t-card
        title="二、扣费类别、金额与归属"
        :bordered="true"
      >
        <div class="bank-fee-form__grid">
          <div class="bank-fee-form__field">
            <label>费用类别（必填）</label>
            <t-select
              v-model="form.feeCategory"
              :options="categoryOptions"
              placeholder="请选择银行扣费类别"
              :disabled="submitting"
            />
          </div>

          <div class="bank-fee-form__field">
            <label>银行扣费金额（元，必填，最多两位小数）</label>
            <t-input
              v-model="form.amountYuan"
              v-input-mode="'decimal'"
              placeholder="例如 50.00"
              :disabled="submitting"
            />
            <span
              v-if="amountRmbHint"
              class="bank-fee-form__hint"
            >{{ amountRmbHint }}</span>
          </div>
        </div>

        <div class="bank-fee-form__attribution">
          <t-tag
            theme="primary"
            variant="light"
          >
            {{ costAttributionLabel }}
          </t-tag>
          <span class="bank-fee-form__hint">
            银行扣费统一归属公司财务费用，绝不摊进任何具体项目成本，无需董事长/总经理事前审批。
          </span>
        </div>
      </t-card>

      <t-card
        v-if="isPostOpeningDeduct && selectedAccountMeta && !accountMissingOpening"
        title="三、资金来源批次自动扣减预览"
        :bordered="true"
      >
        <div class="bank-fee-form__alloc-head">
          <p class="bank-fee-form__hint">
            系统按 ① 公司日常 → ② 统筹待归属 → ③ 其余可用余额充足批次 自动扣减，保障账户余额与来源批次守恒；即使扣自项目款批次，也仅扣减账户资金池，绝不摊进该项目经营成本。
          </p>
          <div class="bank-fee-form__alloc-controls">
            <t-button
              v-if="manualAdjustOpen"
              variant="text"
              size="small"
              :disabled="submitting"
              @click="resetManualToAuto"
            >
              按自动方案重填
            </t-button>
            <t-button
              variant="outline"
              size="small"
              :disabled="submitting || !eligibleManualSources.length"
              @click="toggleManualAdjust"
            >
              {{ manualAdjustOpen ? '收起并恢复自动分配' : '展开手工微调分摊' }}
            </t-button>
          </div>
        </div>

        <t-alert
          v-if="activeAllocationPreview.error"
          theme="error"
          :message="activeAllocationPreview.error"
        />

        <div
          v-if="!manualAdjustOpen && activeAllocationPreview.plan"
          class="bank-fee-form__plan-list"
        >
          <div
            v-for="item in activeAllocationPreview.plan.allocations"
            :key="item.sourceBatchId"
            class="bank-fee-form__plan-row"
          >
            <div class="bank-fee-form__plan-main">
              <strong>
                {{
                  formatBankFeeSourceBatchLabel({
                    sourceStatus: item.sourceStatus,
                    sourceName: item.sourceName,
                    projectStatus: item.projectStatus,
                    projectName: sourceProjectNameById.get(item.sourceBatchId) ?? null
                  })
                }}
              </strong>
              <t-tag
                size="small"
                variant="light"
                theme="default"
              >
                {{ bankFeeAllocationTierLabel(item.tier) }}
              </t-tag>
            </div>
            <div class="bank-fee-form__plan-amounts">
              <span>本次扣减：<strong class="jg-money">{{ formatLedgerMoney(item.amountYuan) }}</strong></span>
              <span class="bank-fee-form__hint">
                扣后该批次剩余 {{ formatLedgerMoney(item.remainingAfterYuan) }}
              </span>
            </div>
          </div>
          <div class="bank-fee-form__plan-summary">
            <span>扣费后预计账户可用余额：</span>
            <strong class="jg-money">
              {{ formatLedgerMoney(activeAllocationPreview.plan.remainingAccountBalanceYuan) }}
            </strong>
          </div>
        </div>

        <p
          v-else-if="!manualAdjustOpen && !activeAllocationPreview.error"
          class="bank-fee-form__hint"
        >
          填写银行扣费金额后，将自动展示本次扣减的资金来源批次预览。
        </p>

        <div
          v-if="manualAdjustOpen"
          class="bank-fee-form__manual-list"
        >
          <div
            v-for="source in eligibleManualSources"
            :key="source.id"
            class="bank-fee-form__manual-row"
          >
            <div class="bank-fee-form__manual-meta">
              <strong>{{ formatBankFeeSourceBatchLabel(source) }}</strong>
              <span class="bank-fee-form__hint">
                当前可用 {{ formatLedgerMoney(source.availableYuan) }}
              </span>
            </div>
            <div class="bank-fee-form__manual-input">
              <t-input
                v-model="manualAllocationInputs[source.id]"
                v-input-mode="'decimal'"
                placeholder="0.00"
                :disabled="submitting"
              />
            </div>
          </div>
          <div
            v-if="activeAllocationPreview.plan"
            class="bank-fee-form__plan-summary"
          >
            <span>手工分摊校验通过，扣费后预计账户可用余额：</span>
            <strong class="jg-money">
              {{ formatLedgerMoney(activeAllocationPreview.plan.remainingAccountBalanceYuan) }}
            </strong>
          </div>
        </div>
      </t-card>

      <t-card
        :title="isPostOpeningDeduct && selectedAccountMeta && !accountMissingOpening ? '四、扣费说明、选填凭证与确认' : '三、扣费说明、选填凭证与确认'"
        :bordered="true"
      >
        <div class="bank-fee-form__field">
          <label>银行扣费摘要 / 核对说明（必填）</label>
          <t-textarea
            v-model="form.evidenceReference"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="请写明银行流水摘要、电子回单号或扣费周期（例如：2026年12月基本户账户管理月费）"
            :disabled="submitting"
          />
        </div>

        <div class="bank-fee-form__field">
          <label>银行回单 / 凭证附件（可选，图片或 PDF）</label>
          <DurableFilePicker
            ref="evidencePickerRef"
            :model-value="stagedEvidenceFiles"
            :owner="auth.user?.id || 'bank-fee'"
            :scope="evidencePickerScope"
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            :limit-bytes="20 * 1024 * 1024"
            :disabled="uploading || submitting"
            :run-mutation="runAttachmentMutation"
            @update:model-value="onEvidenceFilesChange"
          />
          <div
            v-if="evidenceFile"
            class="bank-fee-form__upload-row"
          >
            <span class="bank-fee-form__file-name">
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

        <div class="bank-fee-form__field">
          <label>备注说明（可选）</label>
          <t-textarea
            v-model="form.note"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可补充银行扣费原因或核对备注"
            :disabled="submitting"
          />
        </div>

        <div
          v-if="openingPolicy.requiresPasswordForCreate.value"
          class="bank-fee-form__field"
        >
          <label>本人当前密码二次确认（核对日前历史补录一步生效必填，绝不缓存在本地）</label>
          <t-input
            v-model="form.confirmationPassword"
            type="password"
            autocomplete="off"
            placeholder="请输入本人登录密码以一步确认历史银行扣费补录"
            :disabled="submitting"
          />
        </div>

        <t-alert
          v-if="submitError"
          theme="error"
          :message="submitError"
        />

        <div class="bank-fee-form__actions">
          <t-button
            variant="outline"
            :disabled="submitting"
            @click="router.push('/资金账户')"
          >
            取消返回
          </t-button>
          <t-button
            theme="primary"
            :loading="submitting"
            :disabled="submitting || uploading || accountMissingOpening || !accountOptions.length"
            @click="submit"
          >
            {{
              isResubmit
                ? '保存修改并重提复核'
                : openingPolicy.willDirectConfirm.value
                  ? '确认并登记银行扣费'
                  : '提交财务主管复核'
            }}
          </t-button>
        </div>
      </t-card>
    </div>
  </JgActionPageShell>
</template>

<style scoped>
.bank-fee-form {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.bank-fee-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
}

.bank-fee-form__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-md);
}

.bank-fee-form__field label {
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.bank-fee-form__anchor-bar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-sm) var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.bank-fee-form__attribution {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.bank-fee-form__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.bank-fee-form__alloc-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  margin-bottom: var(--jg-space-md);
}

.bank-fee-form__alloc-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.bank-fee-form__plan-list,
.bank-fee-form__manual-list {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-sm);
}

.bank-fee-form__plan-row,
.bank-fee-form__manual-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.bank-fee-form__plan-main,
.bank-fee-form__manual-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.bank-fee-form__plan-amounts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
}

.bank-fee-form__manual-input {
  width: var(--jg-table-col-money);
}

.bank-fee-form__plan-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-xs);
  padding-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.bank-fee-form__upload-row {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-xs);
}

.bank-fee-form__file-name {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-primary);
}

.bank-fee-form__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-md);
}

:deep(.t-date-picker) {
  width: 100%;
}
</style>
