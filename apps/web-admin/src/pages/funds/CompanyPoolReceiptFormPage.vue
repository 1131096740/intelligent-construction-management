<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { computed, onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import {
  COMPANY_POOL_RECEIPT_CATEGORY_OPTIONS,
  fetchCompanyPoolReceiptDetail,
  fetchCompanyPoolReceiptOptions,
  registerCompanyPoolReceipt,
  resubmitCompanyPoolReceipt,
  uploadCompanyPoolReceiptEvidence,
  type CompanyPoolReceiptCategory,
  type CompanyPoolReceiptOptions
} from "../../api/company-pool-receipt.api";
import { formatUnknownApiError } from "../../api/error-message";
import type {
  FundReceiptEvidenceFile,
  FundReceiptOpeningTreatment
} from "../../api/fund-account-advance.api";
import { useAuthStore } from "../../auth/auth.store";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import { toastSuccess } from "../../lib/feedback-toast";
import { vInputMode } from "../../lib/input-mode";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { formatMoneyInputRmbHint } from "../../lib/rmb-uppercase";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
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
const evidencePickerScope = `company-pool-receipt:${crypto.randomUUID()}`;
const runAttachmentMutation = async (task: () => Promise<void>) => {
  await task();
};

const editId = computed(() =>
  typeof route.params.id === "string" ? route.params.id : null
);
const isResubmit = computed(() => Boolean(editId.value));
const loading = ref(true);
const submitting = ref(false);
const uploading = ref(false);
const loadError = ref("");
const submitError = ref("");

const editRevision = ref(1);
const editCode = ref("");
const returnReasonBanner = ref("");
const options = ref<CompanyPoolReceiptOptions | null>(null);
const evidenceFile = ref<FundReceiptEvidenceFile | null>(null);

const form = reactive({
  scopeKey: "",
  receivedOn: chinaDateOnly(),
  openingTreatment: "post_opening_add" as FundReceiptOpeningTreatment,
  receiptCategory: "legacy_project_collection" as CompanyPoolReceiptCategory,
  sourceLabel: "",
  payerName: "",
  amountYuan: "",
  evidenceReference: "",
  note: "",
  confirmationPassword: "",
  idempotencyKey: crypto.randomUUID()
});

const initialFormSnapshot = ref("");
function serializeFormSnapshot(): string {
  return JSON.stringify({
    scopeKey: form.scopeKey,
    receivedOn: form.receivedOn,
    openingTreatment: form.openingTreatment,
    receiptCategory: form.receiptCategory,
    sourceLabel: form.sourceLabel,
    payerName: form.payerName,
    amountYuan: form.amountYuan,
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

const accountOptions = computed(() =>
  (options.value?.accounts ?? []).map((acc) => ({
    label: `${acc.name}（最近核对 ${acc.asOfDate}）`,
    value: acc.scopeKey
  }))
);

const selectedAccountMeta = computed(
  () =>
    options.value?.accounts.find((item) => item.scopeKey === form.scopeKey) ??
    null
);

const selectedAccount = computed<FundAccountOpeningContext | null>(() => {
  const acc = selectedAccountMeta.value;
  if (!acc) return null;
  return {
    asOfDate: acc.asOfDate,
    balanceYuan: acc.balanceYuan,
    pendingReview: acc.pendingReview,
    allowedOpeningTreatments: acc.allowedOpeningTreatments,
    canRegisterPostOpening: acc.canRegisterPostOpening,
    canRegisterHistorical: acc.canRegisterHistorical,
    directConfirmForHistorical: acc.directConfirmForHistorical,
    requiresPasswordForHistorical: acc.requiresPasswordForHistorical
  };
});

const receivedOnRef = computed({
  get: () => form.receivedOn,
  set: (value: string) => {
    form.receivedOn = value;
  }
});

const openingTreatmentRef = computed({
  get: () => form.openingTreatment,
  set: (value: FundReceiptOpeningTreatment) => {
    form.openingTreatment = value;
  }
});

const openingPolicy = useFundAccountOpeningTreatment({
  account: selectedAccount,
  receivedOn: receivedOnRef,
  openingTreatment: openingTreatmentRef,
  isResubmit,
  receiptLabel: "统筹资金入账"
});

const categoryOptions = computed(() =>
  options.value?.receiptCategories?.length
    ? options.value.receiptCategories
    : COMPANY_POOL_RECEIPT_CATEGORY_OPTIONS
);

const requiresPasswordNow = computed(() => {
  if (isResubmit.value || !selectedAccountMeta.value) return false;
  return form.openingTreatment === "post_opening_add"
    ? selectedAccountMeta.value.requiresPasswordForPostOpening
    : selectedAccountMeta.value.requiresPasswordForHistorical;
});

const willDirectConfirm = computed(() => {
  if (isResubmit.value || !selectedAccountMeta.value) return false;
  return form.openingTreatment === "post_opening_add"
    ? selectedAccountMeta.value.directConfirmForPostOpening
    : selectedAccountMeta.value.directConfirmForHistorical;
});

const amountRmbHint = computed(() => formatMoneyInputRmbHint(form.amountYuan));

async function uploadCompanyPoolReceiptEvidenceWithCapability(
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchCompanyPoolReceiptOptions();
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前岗位无权上传统筹资金入账凭证");
  return uploadCompanyPoolReceiptEvidence(file, idempotencyKey);
}

async function registerCompanyPoolReceiptWithCapability(
  payload: Parameters<typeof registerCompanyPoolReceipt>[0]
) {
  const capability = await fetchCompanyPoolReceiptOptions();
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前岗位无权办理统筹资金入账登记");
  return registerCompanyPoolReceipt(payload);
}

async function resubmitCompanyPoolReceiptWithCapability(
  id: string,
  payload: Parameters<typeof resubmitCompanyPoolReceipt>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitCompanyPoolReceipt(id, payload);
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
    evidenceFile.value = await uploadCompanyPoolReceiptEvidenceWithCapability(
      raw,
      crypto.randomUUID()
    );
    toastSuccess("凭证附件上传成功");
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "凭证附件上传失败");
  } finally {
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    uploading.value = false;
  }
}

function clearEvidenceFile() {
  evidenceFile.value = null;
  stagedEvidenceFiles.value = [];
}

async function submit() {
  submitError.value = "";
  if (!form.scopeKey) {
    submitError.value = "请选择入账资金账户";
    return;
  }
  if (!form.sourceLabel.trim()) {
    submitError.value = "请填写老项目名称或资金说明";
    return;
  }
  if (!form.payerName.trim()) {
    submitError.value = "请填写付款方名称";
    return;
  }
  if (!form.amountYuan.trim()) {
    submitError.value = "请填写入账金额";
    return;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写实际到账核对依据说明";
    return;
  }
  if (requiresPasswordNow.value && !form.confirmationPassword.trim()) {
    submitError.value = "一步生效统筹资金入账必须输入本人登录密码二次确认";
    return;
  }

  submitting.value = true;
  try {
    if (isResubmit.value && editId.value) {
      const updated = await resubmitCompanyPoolReceiptWithCapability(editId.value, {
        expectedRevision: editRevision.value,
        scopeKey: form.scopeKey,
        openingTreatment: form.openingTreatment,
        receiptCategory: form.receiptCategory,
        sourceLabel: form.sourceLabel.trim(),
        payerName: form.payerName.trim(),
        amountYuan: form.amountYuan.trim(),
        receivedOn: form.receivedOn,
        evidenceReference: form.evidenceReference.trim(),
        evidenceFileId: evidenceFile.value?.id ?? null,
        note: form.note.trim() || null
      });
      unsavedGuard.markSubmitted();
      toastSuccess("已修改并重新提交财务主管复核");
      await router.replace(
        `/资金账户/统筹资金入账/${encodeURIComponent(updated.id)}`
      );
      return;
    }

    const res = await registerCompanyPoolReceiptWithCapability({
      scopeKey: form.scopeKey,
      expectedRegistrationId:
        form.openingTreatment === "post_opening_add"
          ? selectedAccountMeta.value?.currentRegistrationId
          : undefined,
      openingTreatment: form.openingTreatment,
      receiptCategory: form.receiptCategory,
      sourceLabel: form.sourceLabel.trim(),
      payerName: form.payerName.trim(),
      amountYuan: form.amountYuan.trim(),
      receivedOn: form.receivedOn,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null,
      confirmationPassword: form.confirmationPassword.trim() || undefined,
      idempotencyKey: form.idempotencyKey
    });
    unsavedGuard.markSubmitted();
    toastSuccess(
      res.status === "confirmed"
        ? "统筹资金入账已生效（已进入公司统筹资金池）"
        : "统筹资金入账已提交，待财务主管复核"
    );
    await router.replace(
      `/资金账户/统筹资金入账/${encodeURIComponent(res.id)}`
    );
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "统筹资金入账提交失败");
  } finally {
    submitting.value = false;
  }
}

onMounted(async () => {
  loading.value = true;
  loadError.value = "";
  try {
    options.value = await fetchCompanyPoolReceiptOptions();
    if (isResubmit.value && editId.value) {
      const detail = await fetchCompanyPoolReceiptDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      returnReasonBanner.value = detail.returnReason ?? "";
      form.scopeKey = detail.scopeKey;
      form.receivedOn = detail.receivedOn;
      form.openingTreatment = detail.openingTreatment;
      form.receiptCategory = detail.receiptCategory;
      form.sourceLabel = detail.sourceLabel;
      form.payerName = detail.payerName;
      form.amountYuan = detail.amountYuan;
      form.evidenceReference = detail.evidenceReference;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
      initialFormSnapshot.value = serializeFormSnapshot();
    } else {
      const qScope = readSingleRouteQuery(route.query, "scopeKey");
      if (
        qScope &&
        options.value.accounts.some((acc) => acc.scopeKey === qScope)
      ) {
        form.scopeKey = qScope;
      } else if (options.value.accounts.length > 0) {
        form.scopeKey = options.value.accounts[0].scopeKey;
      }
    }
  } catch (failure) {
    loadError.value = formatUnknownApiError(
      failure,
      "读取统筹资金入账选项失败"
    );
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <JgActionPageShell
    :title="
      isResubmit
        ? `修改重提统筹资金入账（${editCode}）`
        : '系统外老项目回款 / 公司统筹自有资金入账'
    "
    subtitle="核对日后实收实时增加目标账户余额并形成公司统筹资金池批次（全站合同款/报销/零星采购全可用）；绝不产生外部借款待还本金，绝不计入系统内新项目利润。"
    back-label="返回资金账户"
    @back="router.push('/资金账户?tab=company-pool-receipts')"
  >
    <t-alert
      v-if="returnReasonBanner"
      theme="warning"
      class="section-alert"
      :message="`退回原因：${returnReasonBanner}`"
    />
    <t-alert v-if="loadError" theme="error" class="section-alert" :message="loadError" />
    <t-alert v-if="submitError" theme="error" class="section-alert" :message="submitError" />

    <t-loading :loading="loading">
      <t-card :bordered="true">
        <t-form label-align="top" @submit="submit">
          <div class="form-grid">
            <t-form-item label="入账资金账户" required>
              <t-select
                v-model="form.scopeKey"
                :options="accountOptions"
                placeholder="请选择入账资金账户（公共现金或我方公司账户）"
              />
              <div v-if="selectedAccountMeta" class="field-hint">
                当前核对余额：{{
                  selectedAccountMeta.balanceYuan !== null
                    ? formatLedgerMoney(selectedAccountMeta.balanceYuan)
                    : "余额待核对"
                }}（基准日 {{ selectedAccountMeta.asOfDate }}）
              </div>
            </t-form-item>

            <t-form-item label="收款类别" required>
              <t-select
                v-model="form.receiptCategory"
                :options="categoryOptions"
              />
            </t-form-item>

            <t-form-item label="实际到账日期" required>
              <t-date-picker
                v-model="form.receivedOn"
                value-type="YYYY-MM-DD"
                format="YYYY-MM-DD"
                class="full-width"
              />
            </t-form-item>

            <t-form-item label="余额口径（系统按核对基准日自动防错）" required>
              <t-radio-group v-model="form.openingTreatment">
                <t-radio-button
                  value="post_opening_add"
                  :disabled="openingPolicy.postOpeningDisabled.value"
                >
                  核对后实收（增加余额入统筹池）
                </t-radio-button>
                <t-radio-button
                  value="included_in_opening"
                  :disabled="openingPolicy.includedInOpeningDisabled.value"
                >
                  已含当前核对余额（不动余额）
                </t-radio-button>
              </t-radio-group>
            </t-form-item>
          </div>

          <t-alert
            v-if="openingPolicy.datePolicyError.value"
            theme="error"
            class="section-alert"
            :message="openingPolicy.datePolicyError.value"
          />
          <t-alert
            v-else-if="openingPolicy.sameDayReminder.value"
            theme="warning"
            class="section-alert"
            :message="openingPolicy.sameDayReminder.value"
          />

          <div class="form-grid">
            <t-form-item label="老项目名称或资金说明" required>
              <t-input
                v-model="form.sourceLabel"
                placeholder="例如：2020年老公路项目尾款回款 / 老板自有资金统筹注入"
                :maxlength="160"
              />
            </t-form-item>

            <t-form-item label="付款方名称" required>
              <t-input
                v-model="form.payerName"
                placeholder="请输入实际打款单位或个人名称"
                :maxlength="120"
              />
            </t-form-item>

            <t-form-item label="入账金额（元）" required>
              <t-input
                v-model="form.amountYuan"
                v-input-mode="'decimal'"
                placeholder="请输入正数金额，最多两位小数"
              />
              <div v-if="amountRmbHint" class="field-hint">{{ amountRmbHint }}</div>
            </t-form-item>
          </div>

          <t-form-item label="实际到账核对文字依据" required>
            <t-textarea
              v-model="form.evidenceReference"
              :autosize="{ minRows: 2, maxRows: 4 }"
              placeholder="请填写银行回单号、现金交接单据号或入账核对说明"
              :maxlength="500"
            />
          </t-form-item>

          <t-form-item label="凭证附件（选传，私有加密存储）">
            <div v-if="evidenceFile" class="attached-file-row">
              <span>{{ evidenceFile.originalName }}</span>
              <t-popconfirm
                theme="danger"
                content="确认移除该附件？"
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
              :owner="auth.user?.id || 'company-pool-receipt'"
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
            v-if="requiresPasswordNow"
            label="本人登录密码（一步生效入账须二次确认）"
            required
          >
            <t-input
              v-model="form.confirmationPassword"
              type="password"
              autocomplete="current-password"
              placeholder="请输入您的登录密码"
              data-testid="company-pool-password-input"
            />
          </t-form-item>

          <div class="submit-row">
            <t-button
              variant="outline"
              @click="router.push('/资金账户?tab=company-pool-receipts')"
            >
              取消
            </t-button>
            <t-button
              theme="primary"
              type="submit"
              :loading="submitting"
              data-testid="company-pool-submit-btn"
            >
              {{
                isResubmit
                  ? "保存并重新提交复核"
                  : willDirectConfirm
                    ? "密码确认并一步生效入账"
                    : "提交财务主管复核"
              }}
            </t-button>
          </div>
        </t-form>
      </t-card>
    </t-loading>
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
  align-items: center;
  gap: var(--jg-space-sm);
}
.submit-row {
  margin-top: var(--jg-space-lg);
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}
</style>
