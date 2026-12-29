<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { toastSuccess } from "../../../lib/feedback-toast";
import { vInputMode } from "../../../lib/input-mode";
import { useUnsavedChangesGuard } from "../../../lib/use-unsaved-changes-guard";
import { fetchActiveCompanyEntities } from "../../../api/company-entity.api";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  createDirectSpotPayment,
  fetchSpotProcurementDetail,
  SpotProcurementApiError,
  uploadSpotProcurementDirectPaymentFile,
  type DirectSpotPaymentLinePayload,
  type SpotPaymentPayerAccountKind,
  type SpotProcurementLineReadModel,
  type SpotProcurementPaymentDetailReadModel,
  type SpotProcurementPaymentMethod,
  type SpotProcurementPaymentWriteReadModel,
  type SpotProcurementSettlementSummary,
  type UpdateSpotProcurementPaymentDraftPayload
} from "../../../api/spot-procurement.api";
import {
  SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY,
  spotProcurementQuotationFileError
} from "../../../components/file-upload-policy.config";
import JgFileUploader, { type JgUploaderFileItem } from "../../../components/JgFileUploader.vue";
import { discardUnlinkedPrivateFileWithCapability } from "../../../lib/unlinked-file-cleanup";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import { useAuthStore } from "../../../auth/auth.store";
import {
  calculateSpotProcurementLineAmountCents,
  formatCentsDisplay,
  sumDecimalYuanTexts,
  yuanTextToCentsText
} from "../../../lib/money";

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
  settlementSummary?: SpotProcurementSettlementSummary | null;
  editPayment?: SpotProcurementPaymentDetailReadModel | null;
  uploadDraftFile?: (
    paymentId: string,
    file: File,
    fileName: string,
    idempotencyKey?: string
  ) => Promise<{ id: string }>;
  saveDraft?: (
    paymentId: string,
    payload: UpdateSpotProcurementPaymentDraftPayload
  ) => Promise<SpotProcurementPaymentWriteReadModel>;
  submitDraft?: (
    paymentId: string
  ) => Promise<SpotProcurementPaymentWriteReadModel>;
}>();

const emit = defineEmits<{
  (e: "update:visible", value: boolean): void;
  (e: "created", payload: { id: string; code: string; status: string }): void;
  (e: "updated", payload: { id: string; code: string; status: string; submitted: boolean }): void;
}>();

type DirectAttachmentCategory = "merchant_receipt" | "merchant_quote" | "merchant_invoice" | "other";

const auth = useAuthStore();
const busy = ref(false);
const errorMessage = ref("");
const companies = ref<Array<{ id: string; name: string }>>([]);
const attachmentItems = ref<JgUploaderFileItem[]>([]);
const attachmentCategories = ref<Record<string, DirectAttachmentCategory>>({});
const uploading = computed(() =>
  attachmentItems.value.some((item) => item.uploadState === "uploading")
);
const amountManuallyEdited = ref(false);
const lastAutoMerchant = ref("");
const existingBankAccountLast4 = ref("");
const clientRequestKey = ref("");
const confirmDuplicateSubmit = ref(false);
const duplicateConfirmNotice = ref("");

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

const isEditMode = computed(() => Boolean(props.editPayment?.payment.id));
const dialogHeader = computed(() =>
  props.editPayment?.payment.code
    ? `编辑零星材料付款草稿（${props.editPayment.payment.code}）`
    : "发起零星材料付款审批"
);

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

function parseSafeCents(value: string | null | undefined): bigint {
  if (!value) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

const settlementContext = computed(() => {
  const summary = props.settlementSummary;
  if (!summary) return null;
  const hasEstimated =
    summary.estimatedAmountCents !== null &&
    summary.estimatedAmountCents !== undefined &&
    summary.estimatedAmountCents.trim() !== "";
  const estimatedCents = hasEstimated ? parseSafeCents(summary.estimatedAmountCents) : null;
  const occupiedCents = parseSafeCents(summary.totalOccupiedAmountCents);
  const hasServerRemaining =
    summary.remainingAmountCents !== undefined &&
    summary.remainingAmountCents !== null &&
    summary.remainingAmountCents.trim() !== "";
  const remainingCents = hasServerRemaining
    ? parseSafeCents(summary.remainingAmountCents)
    : estimatedCents !== null
      ? (estimatedCents > occupiedCents ? estimatedCents - occupiedCents : 0n)
      : null;
  const directPaymentCount = summary.directPaymentCount ?? 0;
  const reimbursementCount = summary.reimbursementCount ?? 0;
  const activeCount = directPaymentCount + reimbursementCount;
  const inProgressCount = summary.inProgressCount ?? 0;
  const draftPaymentCount = summary.draftPaymentCount ?? 0;
  const draftReimbursementCount = summary.draftReimbursementCount ?? 0;
  const draftTotalCount =
    summary.draftTotalCount ?? (draftPaymentCount + draftReimbursementCount);
  const draftAmountCents = summary.draftAmountCents ?? "0";
  const hasPriorActivePayments = activeCount > 0 || occupiedCents > 0n;
  const isRemainingExhausted =
    estimatedCents !== null &&
    (remainingCents === null || remainingCents <= 0n || occupiedCents >= estimatedCents);

  return {
    estimatedAmountCents: hasEstimated ? summary.estimatedAmountCents : null,
    estimatedDisplay: hasEstimated ? formatCentsDisplay(summary.estimatedAmountCents) : "待明确",
    occupiedAmountCents: occupiedCents.toString(),
    occupiedDisplay: formatCentsDisplay(occupiedCents.toString()),
    remainingAmountCents: remainingCents !== null ? remainingCents.toString() : null,
    remainingDisplay:
      remainingCents === null
        ? "待明确"
        : isRemainingExhausted
          ? "¥0.00（已满额）"
          : formatCentsDisplay(remainingCents.toString()),
    activeCount,
    directPaymentCount,
    reimbursementCount,
    inProgressCount,
    draftPaymentCount,
    draftTotalCount,
    draftAmountCents,
    hasPriorActivePayments,
    isRemainingExhausted
  };
});

const requestedAmountPlaceholder = computed(() => {
  if (isEditMode.value || !settlementContext.value?.hasPriorActivePayments) {
    return "例如 1280.50";
  }
  if (settlementContext.value.isRemainingExhausted) {
    return "已达采购参考总额，确需追加请手填";
  }
  if (settlementContext.value.remainingAmountCents) {
    const plain = centsTextToPlainYuan(settlementContext.value.remainingAmountCents);
    if (plain) return `剩余参考 ${plain} 元，请手动填写本次金额`;
  }
  return "已有付款申请，请手动填写本次新增金额";
});

const existingPaymentWarningMessage = computed(() => {
  const ctx = settlementContext.value;
  if (isEditMode.value || !ctx?.hasPriorActivePayments) return "";
  const inProgressPart = ctx.inProgressCount > 0 ? `（其中在途 ${ctx.inProgressCount} 笔）` : "";
  if (ctx.isRemainingExhausted) {
    return `本采购单已有 ${ctx.activeCount} 笔有效付款/报销申请${inProgressPart}，累计已申请 ${ctx.occupiedDisplay}，已达或超过采购参考总额（${ctx.estimatedDisplay}）。为防止重复全额申请，系统已清空默认金额；如确需追加差额，请手动核对填写。`;
  }
  const remainingPart =
    ctx.remainingAmountCents !== null ? `，剩余可申请参考金额 ${ctx.remainingDisplay}` : "";
  return `本采购单已有 ${ctx.activeCount} 笔有效付款/报销申请${inProgressPart}，累计已申请 ${ctx.occupiedDisplay}${remainingPart}。为防止重复全额申请，系统不再默认带出整单金额，请按本次实际新增金额核对填写。`;
});

const existingDraftNoticeMessage = computed(() => {
  const ctx = settlementContext.value;
  if (isEditMode.value || !ctx || ctx.draftTotalCount <= 0) return "";
  const draftAmountText =
    parseSafeCents(ctx.draftAmountCents) > 0n
      ? `（草稿金额合计 ${formatCentsDisplay(ctx.draftAmountCents)}，不计入已申请总额）`
      : "";
  return `本采购单下当前有 ${ctx.draftTotalCount} 笔未提交付款/报销草稿${draftAmountText}，建议优先前往「关联付款与报销」继续编辑或删除旧草稿，避免重复建单。`;
});

function normalizeYuanText(value: string): string {
  return value.trim().replace(/[¥￥,\s]/gu, "");
}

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

const POSITIVE_DECIMAL_PATTERN = /^(?:0|[1-9]\d*)(?:\.(\d+))?$/u;

function isPositiveDecimalText(value: string | null | undefined): boolean {
  const trimmed = value?.trim().replace(/,/gu, "");
  if (!trimmed) return false;
  const match = POSITIVE_DECIMAL_PATTERN.exec(trimmed);
  if (!match) return false;
  const digits = `${trimmed.split(".")[0]}${match[1] ?? ""}`;
  return BigInt(digits) > 0n;
}

function computeLineAmountYuanExact(
  quantityText: string,
  unitPriceText: string
): string | null {
  const qty = quantityText.trim().replace(/,/gu, "");
  const price = unitPriceText.trim().replace(/,/gu, "");
  if (!qty || !price) return null;
  try {
    const cents = calculateSpotProcurementLineAmountCents(qty, price);
    return BigInt(cents) > 0n ? centsTextToPlainYuan(cents) : null;
  } catch {
    const qtyMatch = POSITIVE_DECIMAL_PATTERN.exec(qty);
    const priceMatch = POSITIVE_DECIMAL_PATTERN.exec(price);
    if (!qtyMatch || !priceMatch) return null;
    const qtyFrac = qtyMatch[1] ?? "";
    const priceFrac = priceMatch[1] ?? "";
    const qtyUnscaled = BigInt(`${qty.split(".")[0]}${qtyFrac}`);
    const priceUnscaled = BigInt(`${price.split(".")[0]}${priceFrac}`);
    if (qtyUnscaled <= 0n || priceUnscaled <= 0n) return null;
    const divisor = 10n ** BigInt(qtyFrac.length + priceFrac.length);
    const scaledCents = qtyUnscaled * priceUnscaled * 100n;
    const remainder = scaledCents % divisor;
    const cents = scaledCents / divisor + (remainder * 2n >= divisor ? 1n : 0n);
    return cents > 0n ? centsTextToPlainYuan(cents.toString()) : null;
  }
}

function prefillLineFromProcurement(line: SpotProcurementLineReadModel): EditableLine {
  const quantity = line.quantity?.trim() ?? "";
  const rawEstimatedUnitPrice = line.estimatedUnitPrice?.trim() ?? "";
  const rawUnitPrice = line.unitPrice?.trim() ?? "";
  const unitPrice =
    rawEstimatedUnitPrice ||
    (isPositiveDecimalText(rawUnitPrice) ? rawUnitPrice : "");
  let amountYuan =
    line.estimatedAmount?.trim() || centsTextToPlainYuan(line.amountCents);
  if (!amountYuan && quantity && unitPrice) {
    amountYuan = computeLineAmountYuanExact(quantity, unitPrice) ?? "";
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

function blankLineFromProcurement(line: SpotProcurementLineReadModel): EditableLine {
  return {
    materialName: line.materialName,
    specification: line.specification ?? "",
    unit: line.unit ?? "",
    quantity: "",
    unitPrice: "",
    amountYuan: "",
    note: line.note ?? ""
  };
}

function normalizeAttachmentCategory(
  purpose: string
): "merchant_receipt" | "merchant_quote" | "merchant_invoice" | "other" {
  if (purpose === "merchant_receipt" || purpose.includes("收据")) return "merchant_receipt";
  if (purpose === "merchant_quote" || purpose.includes("报价")) return "merchant_quote";
  if (purpose === "merchant_invoice" || purpose.includes("发票")) return "merchant_invoice";
  return "other";
}

function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `spot-pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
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
    attachmentIds: attachmentItems.value.map((item) => item.fileId ?? item.id)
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

function cleanupUncommittedAttachments() {
  for (const item of attachmentItems.value) {
    if (item.uploadedInSession && item.fileId) {
      item.uploadedInSession = false;
      void discardUnlinkedPrivateFileWithCapability(item.fileId);
    }
  }
}

function initFromProps() {
  errorMessage.value = "";
  cleanupUncommittedAttachments();
  attachmentItems.value = [];
  attachmentCategories.value = {};
  amountManuallyEdited.value = false;
  lastAutoMerchant.value = "";
  existingBankAccountLast4.value = "";
  clientRequestKey.value = generateIdempotencyKey();
  confirmDuplicateSubmit.value = false;
  duplicateConfirmNotice.value = "";

  const editing = props.editPayment;
  if (editing) {
    const payment = editing.payment;
    const primaryChannel =
      editing.paymentChannels?.find((item) => item.primary) ??
      editing.paymentChannels?.[0] ??
      payment.payee?.primaryChannel ??
      null;
    const method =
      primaryChannel?.channelType ??
      editing.paymentMethods?.[0]?.value ??
      payment.paymentMethod ??
      "bank_transfer";

    form.paymentType = payment.paymentType ?? "company_direct";
    form.merchantName = payment.merchantName ?? "";
    form.payeeName = payment.payee?.name ?? payment.payeeName ?? "";
    form.merchantPayeeMismatchNote = payment.merchantPayeeMismatchNote ?? "";
    form.requestedAmountYuan = centsTextToPlainYuan(payment.approvalAmountCents);
    form.payerAccountKind = payment.payerAccountKind ?? "pending";
    form.payerCompanyEntityId = payment.payerCompanyEntityId ?? "";
    form.paymentMethod = method;
    form.accountName =
      primaryChannel?.accountName ?? payment.payee?.accountName ?? form.payeeName;
    form.bankName = primaryChannel?.bankName ?? "";
    form.accountNumber = "";
    existingBankAccountLast4.value =
      method === "bank_transfer" ? (primaryChannel?.accountNumberLast4 ?? "") : "";
    form.channelNote = primaryChannel?.note ?? "";
    form.paymentNote = payment.paymentNote ?? "";
    lastAutoMerchant.value = form.merchantName.trim();

    if (editing.actualLines?.length) {
      form.actualLines = editing.actualLines.map((line) => ({
        materialName: line.materialName ?? "",
        specification: line.specification ?? "",
        unit: line.unit ?? "",
        quantity: line.quantity ?? "",
        unitPrice: line.unitPrice ?? "",
        amountYuan: centsTextToPlainYuan(line.amountCents),
        note: line.note ?? ""
      }));
    } else {
      form.actualLines = props.lines.map(prefillLineFromProcurement);
    }

    const nextCategories: Record<string, DirectAttachmentCategory> = {};
    attachmentItems.value = (editing.evidenceFiles ?? [])
      .filter((file) => file.status === "active")
      .map((file) => {
        nextCategories[file.fileId] = normalizeAttachmentCategory(file.purpose);
        return {
          id: file.fileId,
          fileId: file.fileId,
          fileName: file.fileName,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          uploadState: "uploaded" as const,
          uploadedInSession: false,
          canDownload: file.canDownload,
          disabledReason: file.disabledReason
        };
      });
    attachmentCategories.value = nextCategories;

    if (form.requestedAmountYuan) {
      const linesTotal = computeTotalYuanFromLines(form.actualLines);
      amountManuallyEdited.value = linesTotal ? form.requestedAmountYuan !== linesTotal : true;
    } else {
      recomputeTotalFromLines();
    }
    unsavedGuard.resetSubmitted();
    initialFormSnapshot.value = serializeDialogForm();
    return;
  }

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
  if (settlementContext.value?.hasPriorActivePayments) {
    form.actualLines = props.lines.map(blankLineFromProcurement);
    form.requestedAmountYuan = "";
  } else {
    form.actualLines = props.lines.map(prefillLineFromProcurement);
    recomputeTotalFromLines();
  }
  unsavedGuard.resetSubmitted();
  initialFormSnapshot.value = serializeDialogForm();
}

watch(
  () => props.visible,
  async (open, wasOpen) => {
    if (!open) {
      if (wasOpen) {
        cleanupUncommittedAttachments();
      }
      return;
    }
    initFromProps();
    if (!companies.value.length) {
      try {
        const list = await fetchActiveCompanyEntities();
        companies.value = list.map((item) => ({ id: item.id, name: item.name }));
        if (
          form.payerAccountKind === "company" &&
          !form.payerCompanyEntityId &&
          props.editPayment?.payment.payerCompanyName
        ) {
          const matched = companies.value.find(
            (item) => item.name === props.editPayment?.payment.payerCompanyName
          );
          if (matched) {
            form.payerCompanyEntityId = matched.id;
            initialFormSnapshot.value = serializeDialogForm();
          }
        }
      } catch {
        // Optional when payerAccountKind stays pending or public_cash
      }
    } else if (
      form.payerAccountKind === "company" &&
      !form.payerCompanyEntityId &&
      props.editPayment?.payment.payerCompanyName
    ) {
      const matched = companies.value.find(
        (item) => item.name === props.editPayment?.payment.payerCompanyName
      );
      if (matched) {
        form.payerCompanyEntityId = matched.id;
        initialFormSnapshot.value = serializeDialogForm();
      }
    }
  },
  { immediate: true }
);

watch(
  () => form.paymentType,
  (next, prev) => {
    if (next === prev) return;
    const handlerName = auth.user?.name?.trim() ?? "";
    const merchant = form.merchantName.trim();
    if (next === "handler_reimbursement") {
      const prevPayee = form.payeeName.trim();
      form.payeeName = handlerName;
      if (
        !form.accountName.trim() ||
        form.accountName.trim() === merchant ||
        form.accountName.trim() === prevPayee
      ) {
        form.accountName = handlerName;
      }
      form.merchantPayeeMismatchNote = "";
    } else {
      if (
        !form.payeeName.trim() ||
        (handlerName && form.payeeName.trim() === handlerName)
      ) {
        form.payeeName = merchant;
      }
      if (
        !form.accountName.trim() ||
        (handlerName && form.accountName.trim() === handlerName)
      ) {
        form.accountName = form.payeeName.trim() || merchant;
      }
      lastAutoMerchant.value = merchant;
    }
  }
);

function onMerchantBlur() {
  const merchant = form.merchantName.trim();
  if (form.paymentType === "company_direct" && merchant) {
    const payee = form.payeeName.trim();
    const account = form.accountName.trim();
    const prevAuto = lastAutoMerchant.value;
    if (!payee || (prevAuto && payee === prevAuto)) {
      form.payeeName = merchant;
    }
    if (!account || (prevAuto && account === prevAuto)) {
      form.accountName = merchant;
    }
    lastAutoMerchant.value = merchant;
  }
}

function onRequestedAmountChange(value: string | number) {
  const text = String(value ?? "");
  amountManuallyEdited.value = Boolean(text.trim());
  if (duplicateConfirmNotice.value) {
    duplicateConfirmNotice.value = "";
    confirmDuplicateSubmit.value = false;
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
  const [removed] = form.actualLines.splice(index, 1);
  const removedHadAmount = Boolean(removed && isPositiveDecimalText(normalizeYuanText(removed.amountYuan)));
  if (removedHadAmount) {
    amountManuallyEdited.value = false;
  }
  recomputeTotalFromLines({ force: removedHadAmount });
}

function onLineQuantityChange(line: EditableLine, value: string | number | undefined) {
  line.quantity = String(value ?? "");
  onLineMetricChange(line);
}

function onLineMetricChange(line: EditableLine) {
  const computedYuan = computeLineAmountYuanExact(line.quantity, line.unitPrice);
  if (computedYuan) {
    line.amountYuan = computedYuan;
  } else {
    line.amountYuan = "";
  }
  amountManuallyEdited.value = false;
  recomputeTotalFromLines({ force: true });
}

function onLineAmountChange(line: EditableLine, value: string) {
  line.amountYuan = value;
  amountManuallyEdited.value = false;
  recomputeTotalFromLines({ force: true });
}

function computeTotalYuanFromLines(lines: readonly EditableLine[]): string {
  const positiveAmounts: string[] = [];
  for (const line of lines) {
    const normalized = normalizeYuanText(line.amountYuan);
    if (isPositiveDecimalText(normalized)) {
      positiveAmounts.push(normalized);
    }
  }
  const summed = sumDecimalYuanTexts(positiveAmounts);
  if (!summed) {
    return "";
  }
  const [intPart, rawFrac = ""] = summed.split(".");
  if (rawFrac.length <= 2) {
    return `${intPart}.${rawFrac.padEnd(2, "0")}`;
  }
  const unscaled = BigInt(`${intPart}${rawFrac}`);
  const divisor = 10n ** BigInt(rawFrac.length - 2);
  const roundedCents = unscaled / divisor + ((unscaled % divisor) * 2n >= divisor ? 1n : 0n);
  return centsTextToPlainYuan(roundedCents.toString());
}

function recomputeTotalFromLines(options?: { force?: boolean }) {
  if (amountManuallyEdited.value && !options?.force) return;
  const nextTotal = computeTotalYuanFromLines(form.actualLines);
  if (nextTotal !== form.requestedAmountYuan && duplicateConfirmNotice.value) {
    duplicateConfirmNotice.value = "";
    confirmDuplicateSubmit.value = false;
  }
  form.requestedAmountYuan = nextTotal;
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

async function handleAttachmentUpload(
  file: File,
  options: { idempotencyKey: string }
) {
  errorMessage.value = "";
  const fileError = spotProcurementQuotationFileError(file);
  if (fileError) {
    errorMessage.value = fileError;
    throw new Error(fileError);
  }
  const editingId = props.editPayment?.payment.id;
  const uploaded = editingId && props.uploadDraftFile
    ? await props.uploadDraftFile(editingId, file, file.name, options.idempotencyKey)
    : await uploadSpotProcurementDirectPaymentFileWithCapability(
        props.procurementId,
        file,
        file.name,
        options.idempotencyKey
      );
  attachmentCategories.value[uploaded.id] = "merchant_quote";
  toastSuccess(`已上传附件：${file.name}`);
  return {
    fileId: uploaded.id,
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size
  };
}

async function close() {
  if (busy.value || uploading.value) return;
  const allow = await unsavedGuard.requestClose();
  if (!allow) return;
  cleanupUncommittedAttachments();
  emit("update:visible", false);
}

onBeforeUnmount(() => {
  cleanupUncommittedAttachments();
});

async function submit(submitImmediately: boolean) {
  if (busy.value || uploading.value) return;
  errorMessage.value = "";
  const merchantName = form.merchantName.trim();
  if (!merchantName) {
    errorMessage.value = "请填写实际商家或供应商名称";
    return;
  }
  let requestedAmountCents = "";
  try {
    const cleanedYuan = normalizeYuanText(form.requestedAmountYuan);
    requestedAmountCents = yuanTextToCentsText(cleanedYuan);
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
  const canReuseExistingBankAccount = Boolean(
    isEditMode.value && isBankTransfer.value && existingBankAccountLast4.value
  );
  if (isBankTransfer.value) {
    if (
      !form.accountName.trim() ||
      !form.bankName.trim() ||
      (!form.accountNumber.trim() && !canReuseExistingBankAccount)
    ) {
      errorMessage.value = "银行转账必须填写收款户名、开户银行和银行账号";
      return;
    }
  }

  const actualLines: DirectSpotPaymentLinePayload[] = [];
  for (let index = 0; index < form.actualLines.length; index += 1) {
    const line = form.actualLines[index]!;
    if (!line.materialName.trim()) continue;
    let lineCents: string | null = null;
    const rawLineAmount = normalizeYuanText(line.amountYuan);
    if (rawLineAmount) {
      try {
        lineCents = yuanTextToCentsText(rawLineAmount);
      } catch {
        errorMessage.value = `第 ${index + 1} 行材料「${line.materialName.trim()}」小计金额格式不正确（最多两位小数）`;
        return;
      }
    }
    actualLines.push({
      materialName: line.materialName.trim(),
      specification: line.specification.trim() || null,
      unit: line.unit.trim() || null,
      quantity: line.quantity.trim() || null,
      unitPrice: line.unitPrice.trim() || null,
      amountCents: lineCents,
      note: line.note.trim() || null
    });
  }

  const accountName = form.accountName.trim() || payeeName;
  const bankName = isBankTransfer.value ? form.bankName.trim() : "";
  const accountNumber = isBankTransfer.value ? form.accountNumber.trim() : "";
  const channelNote = form.channelNote.trim();
  const primaryChannel = {
    channelType: form.paymentMethod,
    isPrimary: true,
    accountName,
    ...(bankName ? { bankName } : {}),
    ...(accountNumber ? { accountNumber } : {}),
    ...(channelNote ? { note: channelNote } : {})
  };
  const mismatchNote = form.merchantPayeeMismatchNote.trim();
  const paymentNote = form.paymentNote.trim();
  if (attachmentItems.value.some((item) => item.uploadState === "failed")) {
    errorMessage.value = "有支撑附件上传失败，请先重试或移除失败项后再提交";
    return;
  }
  const attachmentsPayload = attachmentItems.value
    .filter((item): item is JgUploaderFileItem & { fileId: string } => Boolean(item.fileId))
    .map((item) => ({
      fileId: item.fileId,
      category: attachmentCategories.value[item.fileId] ?? "merchant_quote"
    }));

  busy.value = true;
  try {
    const editingId = props.editPayment?.payment.id;
    if (editingId) {
      if (!props.saveDraft) throw new Error("当前页面不支持编辑付款草稿，请刷新后重试");
      const updated = await props.saveDraft(editingId, {
        requestedAmountCents,
        paymentType: form.paymentType,
        merchantName,
        payeeName,
        ...(mismatchNote ? { merchantPayeeMismatchNote: mismatchNote } : { merchantPayeeMismatchNote: null }),
        payerAccountKind: form.payerAccountKind,
        payerCompanyEntityId:
          form.payerAccountKind === "company" ? form.payerCompanyEntityId : null,
        paymentNote: paymentNote || null,
        paymentMethods: [form.paymentMethod],
        channels: [primaryChannel],
        attachments: attachmentsPayload,
        actualLines
      });
      let finalStatus = updated.status;
      if (submitImmediately) {
        if (!props.submitDraft) throw new Error("当前页面不支持提交付款审批，请刷新后重试");
        const submitted = await props.submitDraft(editingId);
        finalStatus = submitted.status;
      }
      for (const item of attachmentItems.value) {
        item.uploadedInSession = false;
      }
      unsavedGuard.markSubmitted();
      toastSuccess(
        submitImmediately
          ? "零星材料付款草稿已更新并提交审批（按 5 岗依次审批）"
          : "零星材料付款草稿已保存"
      );
      emit("update:visible", false);
      emit("updated", {
        id: updated.id,
        code: updated.code,
        status: finalStatus,
        submitted: submitImmediately
      });
      return;
    }

    if (!clientRequestKey.value) {
      clientRequestKey.value = generateIdempotencyKey();
    }
    const created = await createDirectSpotPaymentWithCapability(props.procurementId, {
      clientRequestKey: clientRequestKey.value,
      ...(confirmDuplicateSubmit.value ? { confirmDuplicateSubmit: true } : {}),
      requestedAmountCents,
      paymentType: form.paymentType,
      merchantName,
      payeeName,
      merchantPayeeMismatchNote: mismatchNote || null,
      payerAccountKind: form.payerAccountKind,
      payerCompanyEntityId:
        form.payerAccountKind === "company" ? form.payerCompanyEntityId : null,
      paymentNote: paymentNote || null,
      paymentMethods: [form.paymentMethod],
      channels: [primaryChannel],
      attachments: attachmentsPayload,
      actualLines,
      submitImmediately
    });
    for (const item of attachmentItems.value) {
      item.uploadedInSession = false;
    }
    unsavedGuard.markSubmitted();
    toastSuccess(
      submitImmediately
        ? "零星材料付款已提交审批（按 5 岗依次审批）"
        : "零星材料付款草稿已保存"
    );
    emit("update:visible", false);
    emit("created", { id: created.id, code: created.code, status: created.status });
  } catch (error) {
    const errorCode =
      error instanceof SpotProcurementApiError
        ? error.code
        : typeof (error as { code?: unknown } | null)?.code === "string"
          ? ((error as { code: string }).code)
          : null;
    if (errorCode === "SPOT_PAYMENT_DUPLICATE_CONFIRM_REQUIRED") {
      const msg = formatUnknownApiError(
        error,
        "检测到本采购单已存在相同金额的有效付款单，如确需重复发起请勾选下方确认后再提交"
      );
      duplicateConfirmNotice.value = msg;
      errorMessage.value = msg;
      clientRequestKey.value = generateIdempotencyKey();
    } else if (
      errorCode === "SPOT_PAYMENT_IDEMPOTENCY_CONFLICT" ||
      errorCode === "SPOT_PAYMENT_DRAFT_ALREADY_DELETED"
    ) {
      clientRequestKey.value = generateIdempotencyKey();
      errorMessage.value = formatUnknownApiError(
        error,
        isEditMode.value ? "保存零星材料付款草稿失败" : "发起零星材料付款失败"
      );
    } else {
      errorMessage.value = formatUnknownApiError(
        error,
        isEditMode.value ? "保存零星材料付款草稿失败" : "发起零星材料付款失败"
      );
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <t-dialog
    attach="body"
    :visible="visible"
    :header="dialogHeader"
    width="min(820px, 95vw)"
    placement="center"
    :close-on-esc-keydown="!(busy || uploading)"
    :close-on-overlay-click="false"
    destroy-on-close
    :footer="false"
    @close="close"
  >
    <div class="direct-payment-form">
      <t-alert
        theme="info"
        :message="`关联采购：${procurementCode}（${projectName}）。本入口仅用于公司直接付款给商家；自己垫钱或用备用金采购请走「员工垫付报销」（支持自动冲抵备用金与多单合并）。支持分多次发起付款，不限原申请金额/数量及 3000 元上限，提交后按「项目经理 → 物资部主管 → 综合部主管 → 财务主管 → 董事长/总经理（任一人审批）」5 岗依次审批。`"
      />
      <dl
        v-if="!isEditMode && settlementContext"
        class="direct-payment-summary"
        aria-label="采购金额与已申请参考"
      >
        <div class="direct-payment-summary__item">
          <dt>采购参考总额</dt>
          <dd class="jg-money">
            {{ settlementContext.estimatedDisplay }}
          </dd>
        </div>
        <div class="direct-payment-summary__item">
          <dt>已申请金额（{{ settlementContext.activeCount }} 笔）</dt>
          <dd class="jg-money">
            {{ settlementContext.occupiedDisplay }}
          </dd>
        </div>
        <div
          class="direct-payment-summary__item"
          :class="{ 'direct-payment-summary__item--exhausted': settlementContext.isRemainingExhausted }"
        >
          <dt>剩余可申请金额</dt>
          <dd class="jg-money">
            {{ settlementContext.remainingDisplay }}
          </dd>
        </div>
      </dl>
      <t-alert
        v-if="existingPaymentWarningMessage"
        theme="warning"
        :title="settlementContext?.isRemainingExhausted ? '本采购单已满额申请，谨防重复付款' : '本采购单已有付款申请，谨防重复申请'"
        :message="existingPaymentWarningMessage"
      />
      <t-alert
        v-if="existingDraftNoticeMessage"
        theme="warning"
        title="存在未提交的付款草稿"
        :message="existingDraftNoticeMessage"
      />
      <t-alert
        v-if="form.paymentType === 'handler_reimbursement'"
        theme="warning"
        message="该历史草稿原为「经办人垫付报回」，新版已下线该付款类型；如需垫付或用备用金采购，请放弃本草稿并改走「员工垫付报销」。"
      />
      <t-alert
        v-if="errorMessage"
        theme="error"
        :message="errorMessage"
      />
      <div
        v-if="duplicateConfirmNotice"
        class="duplicate-confirm-box"
      >
        <t-checkbox v-model="confirmDuplicateSubmit">
          已知悉已有同金额有效付款单，确认本次仍作为新的付款申请提交
        </t-checkbox>
      </div>

      <div class="form-grid">
        <div class="field">
          <span>付款方式类型</span>
          <div class="direct-payment-type-static">
            <strong>公司直付商家</strong>
            <span class="direct-payment-type-hint">自己垫钱或用备用金采购请走员工垫付报销</span>
          </div>
        </div>

        <label class="field">
          <span>本次付款申请金额（元）*</span>
          <JgMoneyInput
            v-model="form.requestedAmountYuan"
            unit="yuan"
            required
            :placeholder="requestedAmountPlaceholder"
            @update:model-value="onRequestedAmountChange"
          />
          <small
            v-if="!isEditMode && settlementContext?.isRemainingExhausted"
            class="field-danger-hint"
          >
            剩余可申请金额为 ¥0.00，默认已留空；请确认并非重复提交后再手动填写。
          </small>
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
            placeholder="填写商家/收款方名称"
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

        <div class="field">
          <span>我方付款主体</span>
          <t-select
            v-model="form.payerAccountKind"
            :options="[
              { label: '待付款时由财务确定（推荐）', value: 'pending' },
              { label: '指定我方公司账户', value: 'company' },
              { label: '公共现金支付', value: 'public_cash' }
            ]"
          />
        </div>

        <div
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
        </div>

        <div class="field">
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
        </div>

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
            <span>
              收款银行账号 *
              <template v-if="isEditMode && existingBankAccountLast4">
                （当前已录尾号 {{ existingBankAccountLast4 }}，留空沿用原账号，输入则替换）
              </template>
            </span>
            <t-input
              v-model="form.accountNumber"
              v-input-mode="'numeric'"
              :placeholder="
                isEditMode && existingBankAccountLast4
                  ? `留空沿用尾号 ${existingBankAccountLast4}，或输入新账号`
                  : '银行卡号或对公账号'
              "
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
          <h4>
            {{
              !isEditMode && settlementContext?.hasPriorActivePayments
                ? "实际采购材料明细（可选，已有申请记录，金额已留空请按本次新增填写）"
                : "实际采购材料明细（可选，已自动带出申请材料）"
            }}
          </h4>
          <t-button
            size="small"
            variant="outline"
            @click="addLine"
          >
            新增一行
          </t-button>
        </header>
        <div
          v-if="form.actualLines.length"
          class="line-row line-row--head"
          aria-hidden="true"
        >
          <span>材料名称</span>
          <span>规格</span>
          <span>数量</span>
          <span>单价(元)</span>
          <span>小计(元)</span>
          <span />
        </div>
        <div
          v-for="(line, index) in form.actualLines"
          :key="index"
          class="line-row"
        >
          <label class="line-field line-field--wide">
            <span class="line-field__label">材料名称</span>
            <t-input
              v-model="line.materialName"
              size="small"
              placeholder="材料名称"
            />
          </label>
          <label class="line-field">
            <span class="line-field__label">规格</span>
            <t-input
              v-model="line.specification"
              size="small"
              placeholder="规格"
            />
          </label>
          <label class="line-field">
            <span class="line-field__label">数量</span>
            <t-input
              :model-value="line.quantity"
              v-input-mode="'decimal'"
              size="small"
              placeholder="数量"
              @update:model-value="(val: string | number) => onLineQuantityChange(line, val)"
            />
          </label>
          <label class="line-field">
            <span class="line-field__label">单价(元)</span>
            <JgMoneyInput
              :model-value="line.unitPrice"
              unit="yuan"
              :max-decimals="4"
              size="small"
              :show-rmb-hint="false"
              placeholder="单价(元)"
              @update:model-value="(val) => { line.unitPrice = val; onLineMetricChange(line); }"
            />
          </label>
          <label class="line-field">
            <span class="line-field__label">小计(元)</span>
            <JgMoneyInput
              :model-value="line.amountYuan"
              unit="yuan"
              size="small"
              :show-rmb-hint="false"
              placeholder="小计(元)"
              @update:model-value="(val) => onLineAmountChange(line, val)"
            />
          </label>
          <t-button
            class="line-row__remove"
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
          <JgFileUploader
            v-model="attachmentItems"
            variant="compact"
            multiple
            :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
            :max-bytes="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitBytes"
            :validate-file="spotProcurementQuotationFileError"
            :upload="handleAttachmentUpload"
            :disabled="busy"
            select-button-text="选择或拖入支撑附件"
            preview-reason="核对零星材料付款附件"
            download-reason="下载零星材料付款附件"
            @error="(msg) => { errorMessage = msg; }"
          />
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
          {{ isEditMode ? "保存并提交付款审批" : "直接提交付款审批" }}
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
.direct-payment-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
}
.direct-payment-summary__item {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}
.direct-payment-summary__item dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.direct-payment-summary__item dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-subtitle);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}
.direct-payment-summary__item--exhausted {
  border-color: var(--jg-color-danger);
  background: var(--jg-color-bg-danger-soft);
}
.direct-payment-summary__item--exhausted dd {
  color: var(--jg-color-danger);
}
.duplicate-confirm-box {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-warning);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-warning-soft);
}
.field-danger-hint {
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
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
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}
.lines-section__head {
  display: flex;
  flex-wrap: wrap;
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
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) minmax(0, 0.7fr) minmax(0, 0.8fr) minmax(0, 0.9fr) auto;
  gap: var(--jg-space-xs);
  align-items: center;
}
.line-row--head {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.line-field {
  min-width: 0;
}
.line-field__label {
  display: none;
}
.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}
.direct-payment-type-static {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  min-height: 32px;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}
.direct-payment-type-hint {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
@media (max-width: 1023px) {
  .line-row--head {
    display: none;
  }
  .line-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-sm);
  }
  .line-field__label {
    display: block;
    margin-bottom: var(--jg-space-xs);
    color: var(--jg-color-text-secondary);
    font-size: var(--jg-font-size-meta);
  }
  .line-field--wide {
    grid-column: 1 / -1;
  }
  .line-row__remove {
    grid-column: 1 / -1;
    justify-self: end;
  }
}

@media (max-width: 767px) {
  .direct-payment-summary,
  .form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .dialog-actions {
    flex-wrap: wrap;
  }
}
</style>
