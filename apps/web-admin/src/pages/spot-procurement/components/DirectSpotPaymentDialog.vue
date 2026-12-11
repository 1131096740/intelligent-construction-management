<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import type { UploadFile } from "tdesign-vue-next";
import { toastSuccess } from "../../../lib/feedback-toast";
import { useUnsavedChangesGuard } from "../../../lib/use-unsaved-changes-guard";
import { fetchActiveCompanyEntities } from "../../../api/company-entity.api";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  createDirectSpotPayment,
  fetchSpotProcurementDetail,
  uploadSpotProcurementDirectPaymentFile,
  type DirectSpotPaymentLinePayload,
  type SpotPaymentPayerAccountKind,
  type SpotProcurementLineReadModel,
  type SpotProcurementPaymentMethod
} from "../../../api/spot-procurement.api";
import { useAuthStore } from "../../../auth/auth.store";
import { yuanTextToCentsText } from "../../../lib/money";

interface EditableLine {
  materialName: string;
  specification: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  amountYuan: string;
  note: string;
}

const props = defineProps<{
  visible: boolean;
  procurementId: string;
  procurementCode: string;
  projectName: string;
  lines: SpotProcurementLineReadModel[];
}>();

const emit = defineEmits<{
  (e: "update:visible", value: boolean): void;
  (e: "created", payload: { id: string; code: string; status: string }): void;
}>();

const auth = useAuthStore();
const busy = ref(false);
const errorMessage = ref("");
const companies = ref<Array<{ id: string; name: string }>>([]);
const uploadedAttachments = ref<
  Array<{ fileId: string; name: string; category: "merchant_receipt" | "merchant_quote" | "merchant_invoice" | "other" }>
>([]);
const uploadFiles = ref<UploadFile[]>([]);
const uploading = ref(false);
const amountManuallyEdited = ref(false);

const form = reactive({
  paymentType: "company_direct" as "company_direct" | "handler_reimbursement",
  merchantName: "",
  payeeName: "",
  merchantPayeeMismatchNote: "",
  requestedAmountYuan: "",
  payerAccountKind: "pending" as SpotPaymentPayerAccountKind,
  payerCompanyEntityId: "",
  paymentMethod: "bank_transfer" as SpotProcurementPaymentMethod,
  accountName: "",
  bankName: "",
  accountNumber: "",
  channelNote: "",
  paymentNote: "",
  actualLines: [] as EditableLine[]
});

const companyOptions = computed(() =>
  companies.value.map((item) => ({ label: item.name, value: item.id }))
);

const isBankTransfer = computed(() => form.paymentMethod === "bank_transfer");
const showMismatchNote = computed(
  () =>
    form.paymentType === "company_direct" &&
    Boolean(form.merchantName.trim()) &&
    Boolean(form.payeeName.trim()) &&
    form.merchantName.trim() !== form.payeeName.trim()
);

function centsTextToPlainYuan(value: string | null | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed || !/^\d+$/u.test(trimmed)) return "";
  const normalized = trimmed.replace(/^0+(?=\d)/u, "");
  if (normalized === "0") return "";
  const padded = normalized.padStart(3, "0");
  const yuan = padded.slice(0, -2).replace(/^0+(?=\d)/u, "");
  const fraction = padded.slice(-2);
  return `${yuan}.${fraction}`;
}

function prefillLineFromProcurement(line: SpotProcurementLineReadModel): EditableLine {
  const quantity = line.quantity?.trim() ?? "";
  const unitPrice = line.estimatedUnitPrice?.trim() || line.unitPrice?.trim() || "";
  let amountYuan = line.estimatedAmount?.trim() || centsTextToPlainYuan(line.amountCents);
  if (!amountYuan && quantity && unitPrice) {
    const qty = Number(quantity);
    const price = Number(unitPrice);
    if (Number.isFinite(qty) && qty > 0 && Number.isFinite(price) && price > 0) {
      amountYuan = (qty * price).toFixed(2);
    }
  }
  return {
    materialName: line.materialName,
    specification: line.specification ?? "",
    unit: line.unit ?? "",
    quantity,
    unitPrice,
    amountYuan,
    note: line.note ?? ""
  };
}

const initialFormSnapshot = ref("");
function serializeDialogForm(): string {
  return JSON.stringify({
    paymentType: form.paymentType,
    merchantName: form.merchantName,
    payeeName: form.payeeName,
    merchantPayeeMismatchNote: form.merchantPayeeMismatchNote,
    requestedAmountYuan: form.requestedAmountYuan,
    payerAccountKind: form.payerAccountKind,
    payerCompanyEntityId: form.payerCompanyEntityId,
    paymentMethod: form.paymentMethod,
    accountName: form.accountName,
    bankName: form.bankName,
    accountNumber: form.accountNumber,
    channelNote: form.channelNote,
    paymentNote: form.paymentNote,
    actualLines: form.actualLines,
    attachmentIds: uploadedAttachments.value.map((item) => item.fileId)
  });
}
const hasUnsavedChanges = computed(
  () =>
    props.visible &&
    !busy.value &&
    !uploading.value &&
    Boolean(initialFormSnapshot.value) &&
    serializeDialogForm() !== initialFormSnapshot.value
);
const unsavedGuard = useUnsavedChangesGuard({
  isDirty: hasUnsavedChanges,
  message: "零星材料付款弹窗中有未保存的填写内容，关闭后将丢失，确定要离开吗？"
});

function initFromProps() {
  errorMessage.value = "";
  uploadedAttachments.value = [];
  uploadFiles.value = [];
  amountManuallyEdited.value = false;
  form.paymentType = "company_direct";
  form.merchantName = "";
  form.payeeName = "";
  form.merchantPayeeMismatchNote = "";
  form.requestedAmountYuan = "";
  form.payerAccountKind = "pending";
  form.payerCompanyEntityId = "";
  form.paymentMethod = "bank_transfer";
  form.accountName = "";
  form.bankName = "";
  form.accountNumber = "";
  form.channelNote = "";
  form.paymentNote = "";
  form.actualLines = props.lines.map(prefillLineFromProcurement);
  recomputeTotalFromLines();
  unsavedGuard.resetSubmitted();
  initialFormSnapshot.value = serializeDialogForm();
}

watch(
  () => props.visible,
  async (open) => {
    if (!open) return;
    initFromProps();
    if (!companies.value.length) {
      try {
        const list = await fetchActiveCompanyEntities();
        companies.value = list.map((item) => ({ id: item.id, name: item.name }));
      } catch {
        // Optional when payerAccountKind stays pending or public_cash
      }
    }
  },
  { immediate: true }
);

watch(
  () => form.paymentType,
  (next) => {
    if (next === "handler_reimbursement") {
      form.payeeName = auth.user?.name ?? "";
      if (!form.accountName.trim()) form.accountName = auth.user?.name ?? "";
    } else if (!form.payeeName.trim() && form.merchantName.trim()) {
      form.payeeName = form.merchantName.trim();
    }
  }
);

function onMerchantBlur() {
  if (form.paymentType === "company_direct" && !form.payeeName.trim() && form.merchantName.trim()) {
    form.payeeName = form.merchantName.trim();
    if (!form.accountName.trim()) form.accountName = form.merchantName.trim();
  }
}

function addLine() {
  form.actualLines.push({
    materialName: "",
    specification: "",
    unit: "",
    quantity: "",
    unitPrice: "",
    amountYuan: "",
    note: ""
  });
}

function removeLine(index: number) {
  form.actualLines.splice(index, 1);
  recomputeTotalFromLines();
}

function onLineMetricChange(line: EditableLine) {
  const qty = Number(line.quantity);
  const price = Number(line.unitPrice);
  if (Number.isFinite(qty) && qty > 0 && Number.isFinite(price) && price > 0) {
    line.amountYuan = (qty * price).toFixed(2);
  }
  recomputeTotalFromLines();
}

function recomputeTotalFromLines() {
  if (amountManuallyEdited.value) return;
  let sum = 0;
  let hasAny = false;
  for (const line of form.actualLines) {
    const val = Number(line.amountYuan);
    if (Number.isFinite(val) && val > 0) {
      sum += val;
      hasAny = true;
    }
  }
  if (hasAny) {
    form.requestedAmountYuan = sum.toFixed(2);
  }
}

async function uploadSpotProcurementDirectPaymentFileWithCapability(
  procurementIdCoordinate: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  const capability = await fetchSpotProcurementDetail(procurementIdCoordinate);
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "create_direct_payment" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购单不可发起付款审批，请刷新后重试");
  return uploadSpotProcurementDirectPaymentFile(
    procurementIdCoordinate,
    file,
    fileName,
    idempotencyKey
  );
}

async function createDirectSpotPaymentWithCapability(
  procurementIdCoordinate: string,
  payload: Parameters<typeof createDirectSpotPayment>[1]
) {
  const capability = await fetchSpotProcurementDetail(procurementIdCoordinate);
  const operationAllowed = capability.availableActions.some(
    (action) => action.key === "create_direct_payment" && action.enabled
  );
  if (!operationAllowed) throw new Error("当前零星采购单不可发起付款审批，请刷新后重试");
  return createDirectSpotPayment(procurementIdCoordinate, payload);
}

async function onUploadChange(files: UploadFile[]) {
  uploadFiles.value = files;
  const raw = files.at(-1)?.raw;
  if (!raw) return;
  uploading.value = true;
  errorMessage.value = "";
  try {
    const uploaded = await uploadSpotProcurementDirectPaymentFileWithCapability(
      props.procurementId,
      raw,
      raw.name,
      crypto.randomUUID()
    );
    uploadedAttachments.value.push({
      fileId: uploaded.id,
      name: raw.name,
      category: "merchant_quote"
    });
    uploadFiles.value = [];
    toastSuccess(`已上传附件：${raw.name}`);
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "上传付款附件失败");
    uploadFiles.value = [];
  } finally {
    uploading.value = false;
  }
}

function removeUploadedAttachment(index: number) {
  uploadedAttachments.value.splice(index, 1);
}

async function close() {
  if (busy.value || uploading.value) return;
  const allow = await unsavedGuard.requestClose();
  if (!allow) return;
  emit("update:visible", false);
}

async function submit(submitImmediately: boolean) {
  errorMessage.value = "";
  const merchantName = form.merchantName.trim();
  if (!merchantName) {
    errorMessage.value = "请填写实际商家或供应商名称";
    return;
  }
  let requestedAmountCents = "";
  try {
    requestedAmountCents = yuanTextToCentsText(form.requestedAmountYuan);
    if (BigInt(requestedAmountCents) <= 0n) {
      errorMessage.value = "本次付款申请金额必须大于 0 元";
      return;
    }
  } catch {
    errorMessage.value = "请填写有效的付款金额（最多两位小数）";
    return;
  }
  const payeeName =
    form.paymentType === "handler_reimbursement"
      ? form.payeeName.trim() || auth.user?.name || ""
      : form.payeeName.trim();
  if (!payeeName) {
    errorMessage.value = "请填写收款对象名称";
    return;
  }
  if (showMismatchNote.value && !form.merchantPayeeMismatchNote.trim()) {
    errorMessage.value = "实际商家与收款对象不一致时，请说明原因";
    return;
  }
  if (form.payerAccountKind === "company" && !form.payerCompanyEntityId) {
    errorMessage.value = "请选择我方付款公司";
    return;
  }
  if (isBankTransfer.value) {
    if (!form.accountName.trim() || !form.bankName.trim() || !form.accountNumber.trim()) {
      errorMessage.value = "银行转账必须填写收款户名、开户银行和银行账号";
      return;
    }
  }

  const actualLines: DirectSpotPaymentLinePayload[] = form.actualLines
    .filter((line) => line.materialName.trim())
    .map((line) => {
      let lineCents: string | null = null;
      if (line.amountYuan.trim()) {
        try {
          lineCents = yuanTextToCentsText(line.amountYuan);
        } catch {
          lineCents = null;
        }
      }
      return {
        materialName: line.materialName.trim(),
        specification: line.specification.trim() || null,
        unit: line.unit.trim() || null,
        quantity: line.quantity.trim() || null,
        unitPrice: line.unitPrice.trim() || null,
        amountCents: lineCents,
        note: line.note.trim() || null
      };
    });

  busy.value = true;
  try {
    const created = await createDirectSpotPaymentWithCapability(props.procurementId, {
      requestedAmountCents,
      paymentType: form.paymentType,
      merchantName,
      payeeName,
      merchantPayeeMismatchNote: form.merchantPayeeMismatchNote.trim() || null,
      payerAccountKind: form.payerAccountKind,
      payerCompanyEntityId:
        form.payerAccountKind === "company" ? form.payerCompanyEntityId : null,
      paymentNote: form.paymentNote.trim() || null,
      paymentMethods: [form.paymentMethod],
      channels: [
        {
          channelType: form.paymentMethod,
          isPrimary: true,
          accountName: form.accountName.trim() || payeeName,
          bankName: isBankTransfer.value ? form.bankName.trim() : null,
          accountNumber: isBankTransfer.value ? form.accountNumber.trim() : null,
          note: form.channelNote.trim() || null
        }
      ],
      attachments: uploadedAttachments.value.map((item) => ({
        fileId: item.fileId,
        category: item.category
      })),
      actualLines,
      submitImmediately
    });
    unsavedGuard.markSubmitted();
    toastSuccess(
      submitImmediately ? "零星材料付款已直接提交 4 岗并联审批" : "零星材料付款草稿已保存"
    );
    emit("update:visible", false);
    emit("created", { id: created.id, code: created.code, status: created.status });
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "发起零星材料付款失败");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <t-dialog
    :visible="visible"
    header="发起零星材料付款审批"
    width="min(820px, 95vw)"
    :close-on-overlay-click="false"
    :footer="false"
    @close="close"
  >
    <div class="direct-payment-form">
      <t-alert
        theme="info"
        :message="`关联采购：${procurementCode}（${projectName}）。支持分多次发起付款，不限原申请金额/数量及 3000 元上限，提交后由综合部主管、项目经理、财务主管、董事长/总经理 4 岗并联审批。`"
      />
      <t-alert
        v-if="errorMessage"
        theme="error"
        :message="errorMessage"
      />

      <div class="form-grid">
        <label class="field">
          <span>付款方式类型 *</span>
          <t-radio-group v-model="form.paymentType">
            <t-radio value="company_direct">公司直付商家</t-radio>
            <t-radio value="handler_reimbursement">经办人垫付报回</t-radio>
          </t-radio-group>
        </label>

        <label class="field">
          <span>本次付款申请金额（元）*</span>
          <t-input
            v-model="form.requestedAmountYuan"
            placeholder="例如 1280.50"
            @change="amountManuallyEdited = true"
          />
        </label>

        <label class="field">
          <span>实际商家 / 供应商名称 *</span>
          <t-input
            v-model="form.merchantName"
            placeholder="填写实际供货商家名称"
            @blur="onMerchantBlur"
          />
        </label>

        <label class="field">
          <span>收款对象 *</span>
          <t-input
            v-model="form.payeeName"
            :readonly="form.paymentType === 'handler_reimbursement'"
            placeholder="公司直付填商家/收款方，垫付报回默认本人"
          />
        </label>

        <label
          v-if="showMismatchNote"
          class="field field--full"
        >
          <span>实际商家与收款对象不一致说明 *</span>
          <t-input
            v-model="form.merchantPayeeMismatchNote"
            placeholder="例如：商家为个体户，委托老板个人卡收款"
          />
        </label>

        <label class="field">
          <span>我方付款主体</span>
          <t-select
            v-model="form.payerAccountKind"
            :options="[
              { label: '待付款时由财务确定（推荐）', value: 'pending' },
              { label: '指定我方公司账户', value: 'company' },
              { label: '公共现金支付', value: 'public_cash' }
            ]"
          />
        </label>

        <label
          v-if="form.payerAccountKind === 'company'"
          class="field"
        >
          <span>我方付款公司 *</span>
          <t-select
            v-model="form.payerCompanyEntityId"
            :options="companyOptions"
            filterable
            placeholder="选择我方付款公司"
          />
        </label>

        <label class="field">
          <span>收款渠道 *</span>
          <t-select
            v-model="form.paymentMethod"
            :options="[
              { label: '银行转账', value: 'bank_transfer' },
              { label: '微信收款', value: 'wechat' },
              { label: '支付宝收款', value: 'alipay' },
              { label: '现金收款', value: 'cash' }
            ]"
          />
        </label>

        <template v-if="isBankTransfer">
          <label class="field">
            <span>收款账户名称 *</span>
            <t-input
              v-model="form.accountName"
              placeholder="开户户名"
            />
          </label>
          <label class="field">
            <span>开户银行 *</span>
            <t-input
              v-model="form.bankName"
              placeholder="例如：中国建设银行昆明XX支行"
            />
          </label>
          <label class="field field--full">
            <span>收款银行账号 *</span>
            <t-input
              v-model="form.accountNumber"
              placeholder="银行卡号或对公账号"
            />
          </label>
        </template>
        <label
          v-else
          class="field field--full"
        >
          <span>收款渠道说明（可选）</span>
          <t-input
            v-model="form.channelNote"
            placeholder="例如：微信号/支付宝账号或收款备注"
          />
        </label>
      </div>

      <section class="lines-section">
        <header class="lines-section__head">
          <h4>实际采购材料明细（可选，已自动带出申请材料）</h4>
          <t-button
            size="small"
            variant="outline"
            @click="addLine"
          >
            新增一行
          </t-button>
        </header>
        <div
          v-for="(line, index) in form.actualLines"
          :key="index"
          class="line-row"
        >
          <t-input
            v-model="line.materialName"
            size="small"
            placeholder="材料名称"
          />
          <t-input
            v-model="line.specification"
            size="small"
            placeholder="规格"
          />
          <t-input
            v-model="line.quantity"
            size="small"
            placeholder="数量"
            @change="onLineMetricChange(line)"
          />
          <t-input
            v-model="line.unitPrice"
            size="small"
            placeholder="单价(元)"
            @change="onLineMetricChange(line)"
          />
          <t-input
            v-model="line.amountYuan"
            size="small"
            placeholder="小计(元)"
            @change="recomputeTotalFromLines"
          />
          <t-button
            size="small"
            variant="text"
            theme="danger"
            @click="removeLine(index)"
          >
            删
          </t-button>
        </div>
      </section>

      <div class="form-grid">
        <label class="field field--full">
          <span>付款备注（可选）</span>
          <t-textarea
            v-model="form.paymentNote"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="填写送货清单说明、紧急付款备注等"
          />
        </label>

        <div class="field field--full">
          <span>支撑附件（送货单/报价单/收据，可选；发票也可付款后再补传）</span>
          <t-upload
            :files="uploadFiles"
            :auto-upload="false"
            :disabled="uploading || busy"
            accept="image/*,.pdf"
            theme="file"
            @change="onUploadChange"
          />
          <ul
            v-if="uploadedAttachments.length"
            class="attachment-list"
          >
            <li
              v-for="(item, idx) in uploadedAttachments"
              :key="item.fileId"
            >
              <span>{{ item.name }}</span>
              <t-button
                size="small"
                variant="text"
                theme="danger"
                @click="removeUploadedAttachment(idx)"
              >
                移除
              </t-button>
            </li>
          </ul>
        </div>
      </div>

      <footer class="dialog-actions">
        <t-button
          variant="outline"
          :disabled="busy || uploading"
          @click="close"
        >
          取消
        </t-button>
        <t-button
          variant="outline"
          :loading="busy"
          :disabled="uploading"
          @click="submit(false)"
        >
          保存为草稿
        </t-button>
        <t-button
          theme="primary"
          :loading="busy"
          :disabled="uploading"
          @click="submit(true)"
        >
          直接提交付款审批
        </t-button>
      </footer>
    </div>
  </t-dialog>
</template>

<style scoped>
.direct-payment-form {
  display: grid;
  gap: var(--jg-space-md);
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
}
.field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}
.field > span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.field--full {
  grid-column: 1 / -1;
}
.lines-section {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}
.lines-section__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
.lines-section__head h4 {
  margin: 0;
  font-size: var(--jg-font-size-body);
}
.line-row {
  display: grid;
  grid-template-columns: 1.5fr 1fr 0.7fr 0.8fr 0.9fr auto;
  gap: var(--jg-space-xs);
  align-items: center;
}
.attachment-list {
  list-style: none;
  margin: var(--jg-space-xs) 0 0;
  padding: 0;
  display: grid;
  gap: var(--jg-space-xs);
}
.attachment-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}
.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: 1px solid var(--jg-color-border);
}
@media (max-width: 767px) {
  .form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .line-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .dialog-actions {
    flex-wrap: wrap;
  }
}
</style>
