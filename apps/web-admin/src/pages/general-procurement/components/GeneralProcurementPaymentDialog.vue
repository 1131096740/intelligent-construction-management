<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import type { UploadFile } from "tdesign-vue-next";
import { businessAmountToPaymentCents } from "@jiangkong/shared-domain";
import {
  fetchProcurementDetail,
  type GeneralProcurementSettlementSummary,
  type ProcurementDetail
} from "../../../api/general-procurement.api";
import {
  attachExpenseClaimAttachment,
  createExpenseClaim,
  fetchExpenseClaimActionCapability,
  submitExpenseClaim,
  uploadExpenseClaimDraftAttachmentFile,
  type CreateExpenseClaimPayload,
  type ExpensePaymentSubjectKind
} from "../../../api/expense-claim.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { formatCentsDisplay } from "../../../lib/money";
import { useUnsavedChangesGuard } from "../../../lib/use-unsaved-changes-guard";
import { SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY } from "../../../components/file-upload-policy.config";
import { formatFileSize } from "../../../components/file-upload-summary.config";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";

export interface PaymentSubjectOption {
  label: string;
  value: string;
}

interface PendingAttachmentItem {
  id: string;
  file: File;
  uploaded: boolean;
}

const PAYMENT_METHOD_OPTIONS: Array<{ label: string; value: string }> = [
  { label: "银行转账", value: "bank_transfer" },
  { label: "微信收款", value: "wechat" },
  { label: "支付宝收款", value: "alipay" },
  { label: "现金收款", value: "cash" }
];

const ALLOWED_ATTACHMENT_EXTENSIONS = SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute
  .split(",")
  .map((item) => item.trim().toLowerCase())
  .filter(Boolean);

const props = defineProps<{
  visible: boolean;
  detail: ProcurementDetail;
  settlementSummary?: GeneralProcurementSettlementSummary | null;
  paymentSubjectOptions: PaymentSubjectOption[];
}>();

const emit = defineEmits<{
  "update:visible": [value: boolean];
  completed: [claimId: string];
  "draft-created": [claimId: string];
  "open-draft": [claimId: string];
}>();

const busy = ref(false);
const submitMode = ref<"draft" | "submit" | null>(null);
const dialogError = ref("");
const uploadProgress = ref("");
const paymentKey = ref("");
const createdDraft = ref<{ id: string; code: string } | null>(null);
const pendingAttachments = ref<PendingAttachmentItem[]>([]);

const form = reactive({
  amountCents: "",
  paymentSubjectChoice: "public_cash",
  payeeName: "",
  paymentMethod: "bank_transfer",
  payeeAccountName: "",
  payeeBankName: "",
  payeeBankAccount: "",
  payeeNote: "",
  reason: ""
});

const isBankTransfer = computed(() => form.paymentMethod === "bank_transfer");

const approvalFlowHint = computed(() => {
  if (!props.detail.projectId) {
    return "公司日常综合采购直付：提交后按「综合部主管 → 财务主管 → 副总经理 → 董事长/总经理（任一人审批）」依次审批。";
  }
  return "项目综合采购直付：提交后按「项目经理 → 综合部主管 → 财务主管 → 副总经理 → 董事长/总经理（任一人审批）」依次审批；按实际采购金额发起，支持分笔申请。";
});

function parseSafeCents(value: string | null | undefined): bigint {
  if (!value) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

const referenceSummary = computed(() => {
  const source = props.settlementSummary ?? props.detail.settlementSummary ?? null;
  const draftItems = (props.detail.payments ?? []).filter((item) => item.status === "draft");
  const fallbackDraftTotalCount = draftItems.length;
  let fallbackDraftAmount = 0n;
  for (const item of draftItems) {
    fallbackDraftAmount += parseSafeCents(item.requestedAmountCents);
  }

  let estimatedAmountCents: string | null = null;
  let occupiedCents = 0n;
  let activeCount = 0;
  let remainingCents: bigint | null = null;
  let draftTotalCount = fallbackDraftTotalCount;
  let draftAmountCents = fallbackDraftAmount.toString();

  if (source) {
    estimatedAmountCents = source.estimatedAmountCents ?? null;
    occupiedCents = parseSafeCents(source.totalOccupiedAmountCents);
    activeCount = (source.directPaymentCount ?? 0) + (source.reimbursementCount ?? 0);
    if (source.remainingAmountCents !== undefined && source.remainingAmountCents !== null) {
      remainingCents = parseSafeCents(source.remainingAmountCents);
    } else if (estimatedAmountCents !== null) {
      const est = parseSafeCents(estimatedAmountCents);
      remainingCents = est > occupiedCents ? est - occupiedCents : 0n;
    }
    if (source.draftTotalCount !== undefined) {
      draftTotalCount = source.draftTotalCount;
    } else if (source.draftPaymentCount !== undefined || source.draftReimbursementCount !== undefined) {
      draftTotalCount = (source.draftPaymentCount ?? 0) + (source.draftReimbursementCount ?? 0);
    } else {
      draftTotalCount = fallbackDraftTotalCount;
    }
    draftAmountCents = source.draftAmountCents ?? fallbackDraftAmount.toString();
  } else {
    const activeItems = (props.detail.payments ?? []).filter(
      (item) => !["draft", "rejected", "voided", "withdrawn", "returned", "abandoned"].includes(item.status)
    );
    activeCount = activeItems.length;
    for (const item of activeItems) {
      occupiedCents += parseSafeCents(item.requestedAmountCents);
    }
    const rawEstimated = props.detail.estimatedAmount != null ? String(props.detail.estimatedAmount).trim() : "";
    if (rawEstimated) {
      try {
        estimatedAmountCents = businessAmountToPaymentCents(rawEstimated);
      } catch {
        estimatedAmountCents = null;
      }
    } else if (props.detail.lineSummary?.knownLineEstimatedSubtotal != null) {
      try {
        estimatedAmountCents = businessAmountToPaymentCents(
          String(props.detail.lineSummary.knownLineEstimatedSubtotal).trim()
        );
      } catch {
        estimatedAmountCents = null;
      }
    } else if (props.detail.requestProtocolVersion !== 2 && props.detail.requestedAmountCents) {
      estimatedAmountCents = props.detail.requestedAmountCents;
    }
    if (estimatedAmountCents !== null) {
      const est = parseSafeCents(estimatedAmountCents);
      remainingCents = est > occupiedCents ? est - occupiedCents : 0n;
    }
  }

  const estimatedCents = estimatedAmountCents !== null ? parseSafeCents(estimatedAmountCents) : null;
  const hasPriorActivePayments = activeCount > 0 || occupiedCents > 0n;
  const isRemainingExhausted =
    estimatedCents !== null && (remainingCents === null || remainingCents <= 0n || occupiedCents >= estimatedCents);

  return {
    estimatedDisplay: estimatedAmountCents !== null ? formatCentsDisplay(estimatedAmountCents) : "待明确",
    occupiedDisplay: formatCentsDisplay(occupiedCents.toString()),
    remainingDisplay:
      remainingCents === null
        ? "待明确"
        : isRemainingExhausted
          ? "¥0.00（已满额）"
          : formatCentsDisplay(remainingCents.toString()),
    activeCount,
    hasPriorActivePayments,
    isRemainingExhausted,
    draftTotalCount,
    draftAmountCents
  };
});

const existingPaymentReminder = computed(() => {
  const refSummary = referenceSummary.value;
  if (!refSummary.hasPriorActivePayments) return "";
  if (refSummary.isRemainingExhausted) {
    return `本综合采购单已有 ${refSummary.activeCount} 笔有效付款/报销申请（累计 ${refSummary.occupiedDisplay}），已达或超过预估金额（${refSummary.estimatedDisplay}）；如需追加差额请核对本次金额，谨防重复申请。`;
  }
  return `本综合采购单已有 ${refSummary.activeCount} 笔有效付款/报销申请（累计 ${refSummary.occupiedDisplay}，剩余参考金额 ${refSummary.remainingDisplay}），支持分笔申请，请核对本次金额避免重复。`;
});

const existingDraftReminder = computed(() => {
  const refSummary = referenceSummary.value;
  if (refSummary.draftTotalCount <= 0) return "";
  const draftAmountPart =
    parseSafeCents(refSummary.draftAmountCents) > 0n
      ? `（草稿金额合计 ${formatCentsDisplay(refSummary.draftAmountCents)}，不计入已申请总额）`
      : "";
  return `您在本综合采购单下当前有 ${refSummary.draftTotalCount} 笔未提交或已退回草稿${draftAmountPart}，建议先核对或编辑已有草稿，避免重复发起。`;
});

function resolveDefaultPaymentSubjectChoice(detail: Pick<ProcurementDetail, "projectId">): string {
  return detail.projectId ? "pending" : "public_cash";
}

const initialFormSnapshot = ref("");
function serializeDialogForm(): string {
  return JSON.stringify({
    amountCents: form.amountCents,
    paymentSubjectChoice: form.paymentSubjectChoice,
    payeeName: form.payeeName,
    paymentMethod: form.paymentMethod,
    payeeAccountName: form.payeeAccountName,
    payeeBankName: form.payeeBankName,
    payeeBankAccount: form.payeeBankAccount,
    payeeNote: form.payeeNote,
    reason: form.reason,
    pendingAttachmentsCount: pendingAttachments.value.filter((item) => !item.uploaded).length
  });
}
const hasUnsavedChanges = computed(
  () =>
    props.visible &&
    !busy.value &&
    !createdDraft.value &&
    Boolean(initialFormSnapshot.value) &&
    serializeDialogForm() !== initialFormSnapshot.value
);
const unsavedGuard = useUnsavedChangesGuard({
  isDirty: hasUnsavedChanges,
  message: "综合采购付款弹窗中有未保存的填写内容，关闭后将丢失，确定要离开吗？"
});

function resetForm() {
  dialogError.value = "";
  uploadProgress.value = "";
  createdDraft.value = null;
  pendingAttachments.value = [];
  paymentKey.value = crypto.randomUUID();
  form.amountCents = "";
  form.paymentSubjectChoice = resolveDefaultPaymentSubjectChoice(props.detail);
  form.payeeName = "";
  form.paymentMethod = "bank_transfer";
  form.payeeAccountName = "";
  form.payeeBankName = "";
  form.payeeBankAccount = "";
  form.payeeNote = "";
  form.reason = props.detail.reason ?? "";
  unsavedGuard.resetSubmitted();
  initialFormSnapshot.value = serializeDialogForm();
}

watch(
  () => props.visible,
  (open) => {
    if (open) {
      resetForm();
    } else {
      dialogError.value = "";
      uploadProgress.value = "";
    }
  },
  { immediate: true }
);

function parsePaymentSubjectChoice(
  choice: string
): { paymentSubjectKind: ExpensePaymentSubjectKind; companyEntityId: string | null } {
  if (choice === "public_cash") return { paymentSubjectKind: "public_cash", companyEntityId: null };
  if (choice === "pending") return { paymentSubjectKind: "pending", companyEntityId: null };
  if (choice.startsWith("company:")) {
    const id = choice.slice("company:".length);
    if (id) return { paymentSubjectKind: "company", companyEntityId: id };
  }
  throw new Error("请选择拟付款主体");
}

function validatePaymentAttachmentFile(file: { name: string; size: number }): string | null {
  const fileName = file.name.toLowerCase();
  if (!ALLOWED_ATTACHMENT_EXTENSIONS.some((ext) => fileName.endsWith(ext))) {
    return `付款依据附件「${file.name}」的文件格式不支持，请上传图片、PDF 或 Word/Excel 文件`;
  }
  if (file.size > SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitBytes) {
    return `付款依据附件「${file.name}」大小${SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitText}`;
  }
  return null;
}

function handleAttachmentSelect(files: UploadFile[]) {
  const rawFiles = files
    .map((item) => item.raw)
    .filter((file): file is File => file instanceof File);
  if (!rawFiles.length) return;

  const invalidMessages: string[] = [];
  for (const file of rawFiles) {
    const message = validatePaymentAttachmentFile(file);
    if (message) {
      invalidMessages.push(message);
      continue;
    }
    pendingAttachments.value.push({
      id: crypto.randomUUID(),
      file,
      uploaded: false
    });
  }

  if (invalidMessages.length) {
    dialogError.value = invalidMessages.join("；");
  } else if (!createdDraft.value) {
    dialogError.value = "";
  }
}

function removeAttachment(id: string) {
  if (busy.value) return;
  pendingAttachments.value = pendingAttachments.value.filter(
    (item) => item.id !== id || item.uploaded
  );
}

function validateForm(): {
  subject: { paymentSubjectKind: ExpensePaymentSubjectKind; companyEntityId: string | null };
  paymentMethod: string;
} {
  if (!form.amountCents || !/^\d+$/.test(form.amountCents) || BigInt(form.amountCents) <= 0n) {
    throw new Error("请填写大于 0 的本次付款金额");
  }
  const subject = parsePaymentSubjectChoice(form.paymentSubjectChoice);
  if (!props.detail.projectId && subject.paymentSubjectKind === "pending") {
    throw new Error("公司日常综合采购请明确我方付款公司或公共现金");
  }
  if (!form.payeeName.trim()) {
    throw new Error("请填写收款对象");
  }
  if (!form.reason.trim()) {
    throw new Error("请填写付款事由");
  }
  const paymentMethod = form.paymentMethod.trim();
  if (!paymentMethod) {
    throw new Error("请选择收款方式");
  }
  if (paymentMethod === "bank_transfer") {
    if (!form.payeeAccountName.trim()) {
      throw new Error("请填写收款账户名称");
    }
    if (!form.payeeBankName.trim()) {
      throw new Error("请填写开户银行");
    }
    if (!form.payeeBankAccount.trim()) {
      throw new Error("请填写收款账号");
    }
  }
  return { subject, paymentMethod };
}

function buildCreatePayload(
  subject: { paymentSubjectKind: ExpensePaymentSubjectKind; companyEntityId: string | null },
  paymentMethod: string
): CreateExpenseClaimPayload {
  const bankTransfer = paymentMethod === "bank_transfer";
  const baseReason = form.reason.trim();
  const payeeNote = bankTransfer ? "" : form.payeeNote.trim();
  const reason = payeeNote ? `${baseReason}（收款说明：${payeeNote}）` : baseReason;

  return {
    claimType: "incidental_expense",
    incidentalExpenseCategory: `procurement_${props.detail.category}`,
    generalProcurementId: props.detail.id,
    generalProcurementRequestKey: paymentKey.value,
    ...(props.detail.projectId ? { projectId: props.detail.projectId } : {}),
    paymentSubjectKind: subject.paymentSubjectKind,
    companyEntityId: subject.companyEntityId,
    requestedAmountCents: form.amountCents,
    reason,
    payeeName: form.payeeName.trim(),
    paymentMethod,
    ...(bankTransfer ? { payeeAccountName: form.payeeAccountName.trim() } : {}),
    ...(bankTransfer ? { payeeBankName: form.payeeBankName.trim() } : {}),
    ...(bankTransfer ? { payeeBankAccount: form.payeeBankAccount.trim() } : {})
  };
}

async function createExpenseClaimWithCapability(body: Parameters<typeof createExpenseClaim>[0]) {
  const capability = await fetchProcurementDetail(body.generalProcurementId!);
  const operationAllowed = capability.canRequestPayment;
  if (!operationAllowed) throw new Error("当前申请不能继续请款，请刷新后重试");
  return createExpenseClaim(body);
}

async function uploadExpenseClaimDraftAttachmentWithCapability(claimId: string, file: File) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("attach_expense_claim_attachment");
  if (!operationAllowed) throw new Error("当前用户不能上传该草稿附件");
  return uploadExpenseClaimDraftAttachmentFile(claimId, file, file.name);
}

async function attachExpenseClaimAttachmentWithCapability(
  claimId: string,
  body: Parameters<typeof attachExpenseClaimAttachment>[1]
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const matchesRequestedClaim = capability.claimId === claimId;
  if (!matchesRequestedClaim) throw new Error("费用申请已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("attach_expense_claim_attachment");
  if (!operationAllowed) throw new Error("当前用户不能维护该草稿附件");
  return attachExpenseClaimAttachment(claimId, body);
}

async function submitExpenseClaimWithCapability(claimId: string) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const operationAllowed = capability.availableActions.includes("submit_expense_claim");
  if (!operationAllowed) throw new Error("当前付款申请不可提交审批，请刷新后重试");
  return submitExpenseClaim(claimId);
}

async function handleClose() {
  if (busy.value) return;
  const allow = await unsavedGuard.requestClose();
  if (!allow) return;
  dialogError.value = "";
  uploadProgress.value = "";
  emit("update:visible", false);
}

function onVisibleUpdate(next: boolean) {
  if (!next) {
    void handleClose();
    return;
  }
  emit("update:visible", true);
}

function openCreatedDraft() {
  if (!createdDraft.value || busy.value) return;
  const claimId = createdDraft.value.id;
  unsavedGuard.markSubmitted();
  dialogError.value = "";
  uploadProgress.value = "";
  emit("update:visible", false);
  emit("open-draft", claimId);
}

async function savePayment(submitImmediately = false) {
  if (busy.value) return;
  dialogError.value = "";
  uploadProgress.value = "";

  let payload: CreateExpenseClaimPayload | null = null;
  if (!createdDraft.value) {
    try {
      if (props.detail.requestProtocolVersion !== 2 && !props.detail.projectId) {
        throw new Error("历史综合采购申请缺少项目，不能请款");
      }
      const { subject, paymentMethod } = validateForm();
      payload = buildCreatePayload(subject, paymentMethod);
    } catch (cause) {
      dialogError.value = formatUnknownApiError(cause, "请核对付款信息后重试");
      return;
    }
  }

  busy.value = true;
  submitMode.value = submitImmediately ? "submit" : "draft";
  try {
    let draft = createdDraft.value;
    if (!draft) {
      const saved = await createExpenseClaimWithCapability(payload!);
      draft = { id: saved.id, code: saved.code };
      createdDraft.value = draft;
      emit("draft-created", saved.id);
    }

    const remaining = pendingAttachments.value.filter((item) => !item.uploaded);
    for (const [index, item] of remaining.entries()) {
      uploadProgress.value = `正在上传并绑定付款依据附件（${index + 1}/${remaining.length}）：${item.file.name}`;
      try {
        const uploaded = await uploadExpenseClaimDraftAttachmentWithCapability(draft.id, item.file);
        await attachExpenseClaimAttachmentWithCapability(draft.id, {
          fileId: uploaded.id,
          category: "other"
        });
        item.uploaded = true;
      } catch (attachCause) {
        const reason = formatUnknownApiError(attachCause, "附件上传或绑定失败");
        dialogError.value = `付款草稿（${draft.code}）已创建，但附件「${item.file.name}」上传或绑定失败（${reason}）${
          submitImmediately ? "，已停止提交审批" : ""
        }。请重试或前往草稿单继续补传。`;
        uploadProgress.value = "";
        return;
      }
    }
    uploadProgress.value = "";

    if (submitImmediately) {
      try {
        await submitExpenseClaimWithCapability(draft.id);
      } catch (submitCause) {
        const reason = formatUnknownApiError(submitCause, "提交付款审批失败");
        dialogError.value = `付款草稿（${draft.code}）已创建${
          pendingAttachments.value.length ? "且附件已绑定" : ""
        }，但提交审批失败（${reason}）。请重试或前往草稿单继续提交。`;
        return;
      }
    }

    unsavedGuard.markSubmitted();
    dialogError.value = "";
    emit("update:visible", false);
    emit("completed", draft.id);
  } catch (cause) {
    dialogError.value = formatUnknownApiError(cause, "发起付款审批失败，请核对后重试");
  } finally {
    busy.value = false;
    submitMode.value = null;
    uploadProgress.value = "";
  }
}

const hasPendingAttachments = computed(() =>
  pendingAttachments.value.some((item) => !item.uploaded)
);
const draftRecoveryMessage = computed(() =>
  createdDraft.value
    ? hasPendingAttachments.value
      ? `已生成付款草稿 ${createdDraft.value.code}，基础信息已锁定，可补传失败附件或直接前往草稿单处理。`
      : `已生成付款草稿 ${createdDraft.value.code}，基础信息与附件已保存，可重试提交审批或前往草稿单继续处理。`
    : ""
);
const draftRecoveryActionLabel = computed(() =>
  hasPendingAttachments.value ? "前往草稿单补传附件" : "前往草稿单继续处理"
);

defineExpose({
  form,
  dialogError,
  busy,
  uploadProgress,
  pendingAttachments,
  createdDraft,
  hasPendingAttachments,
  draftRecoveryMessage,
  draftRecoveryActionLabel,
  isBankTransfer,
  handleAttachmentSelect,
  removeAttachment,
  savePayment,
  handleClose,
  openCreatedDraft
});
</script>

<template>
  <t-dialog
    attach="body"
    :visible="visible"
    header="发起综合采购付款审批"
    width="min(800px, 94vw)"
    placement="center"
    :close-on-esc-keydown="!busy"
    :close-on-overlay-click="false"
    destroy-on-close
    @close="handleClose"
    @update:visible="onVisibleUpdate"
  >
    <div class="gp-payment-dialog__body">
      <t-alert
        theme="info"
        :message="approvalFlowHint"
      />
      <dl
        class="gp-payment-dialog__summary"
        aria-label="综合采购参考金额摘要"
      >
        <div class="gp-payment-dialog__summary-item">
          <dt>采购预估金额</dt>
          <dd class="jg-money">
            {{ referenceSummary.estimatedDisplay }}
          </dd>
        </div>
        <div class="gp-payment-dialog__summary-item">
          <dt>已申请金额（{{ referenceSummary.activeCount }} 笔）</dt>
          <dd class="jg-money">
            {{ referenceSummary.occupiedDisplay }}
          </dd>
        </div>
        <div
          class="gp-payment-dialog__summary-item"
          :class="{ 'gp-payment-dialog__summary-item--exhausted': referenceSummary.isRemainingExhausted }"
        >
          <dt>剩余参考金额</dt>
          <dd class="jg-money">
            {{ referenceSummary.remainingDisplay }}
          </dd>
        </div>
      </dl>
      <t-alert
        v-if="existingPaymentReminder"
        theme="warning"
        :message="existingPaymentReminder"
      />
      <t-alert
        v-if="existingDraftReminder"
        theme="warning"
        :message="existingDraftReminder"
      />
      <t-alert
        v-if="dialogError"
        theme="error"
        :message="dialogError"
      />
      <div
        v-if="createdDraft"
        class="gp-payment-dialog__draft-recovery"
      >
        <span>{{ draftRecoveryMessage }}</span>
        <t-button
          size="small"
          theme="primary"
          variant="outline"
          :disabled="busy"
          @click="openCreatedDraft"
        >
          {{ draftRecoveryActionLabel }}
        </t-button>
      </div>

      <div class="gp-payment-dialog__grid">
        <label class="gp-payment-dialog__field">
          <span class="gp-payment-dialog__label">本次付款金额（元）<em class="gp-payment-dialog__req">*</em></span>
          <JgMoneyInput
            :key="paymentKey"
            v-model="form.amountCents"
            unit="cents"
            :disabled="busy || Boolean(createdDraft)"
            placeholder="填写本次付款金额（元）"
          />
        </label>

        <label class="gp-payment-dialog__field">
          <span class="gp-payment-dialog__label">拟付款主体<em class="gp-payment-dialog__req">*</em></span>
          <t-select
            v-model="form.paymentSubjectChoice"
            :options="paymentSubjectOptions"
            :disabled="busy || Boolean(createdDraft)"
            placeholder="选择我方主体公司、公共现金或待付款时确定"
          />
        </label>

        <label class="gp-payment-dialog__field">
          <span class="gp-payment-dialog__label">收款对象<em class="gp-payment-dialog__req">*</em></span>
          <t-input
            v-model="form.payeeName"
            :disabled="busy || Boolean(createdDraft)"
            placeholder="填写供应商或收款人名称"
          />
        </label>

        <label class="gp-payment-dialog__field">
          <span class="gp-payment-dialog__label">收款方式<em class="gp-payment-dialog__req">*</em></span>
          <t-select
            v-model="form.paymentMethod"
            :options="PAYMENT_METHOD_OPTIONS"
            :disabled="busy || Boolean(createdDraft)"
            placeholder="选择收款方式"
          />
        </label>

        <template v-if="isBankTransfer">
          <label class="gp-payment-dialog__field">
            <span class="gp-payment-dialog__label">收款账户名称<em class="gp-payment-dialog__req">*</em></span>
            <t-input
              v-model="form.payeeAccountName"
              :disabled="busy || Boolean(createdDraft)"
              placeholder="填写收款开户户名"
            />
          </label>

          <label class="gp-payment-dialog__field">
            <span class="gp-payment-dialog__label">开户银行<em class="gp-payment-dialog__req">*</em></span>
            <t-input
              v-model="form.payeeBankName"
              :disabled="busy || Boolean(createdDraft)"
              placeholder="例如：中国建设银行昆明XX支行"
            />
          </label>

          <label class="gp-payment-dialog__field gp-payment-dialog__field--full">
            <span class="gp-payment-dialog__label">收款账号<em class="gp-payment-dialog__req">*</em></span>
            <t-input
              v-model="form.payeeBankAccount"
              :disabled="busy || Boolean(createdDraft)"
              placeholder="填写银行卡号或对公账号"
            />
          </label>
        </template>

        <label
          v-else
          class="gp-payment-dialog__field gp-payment-dialog__field--full"
        >
          <span class="gp-payment-dialog__label">收款说明 / 账号备注（选填）</span>
          <t-input
            v-model="form.payeeNote"
            :disabled="busy || Boolean(createdDraft)"
            placeholder="选填，例如微信号、支付宝账号或现金收款备注"
          />
        </label>

        <label class="gp-payment-dialog__field gp-payment-dialog__field--full">
          <span class="gp-payment-dialog__label">付款事由<em class="gp-payment-dialog__req">*</em></span>
          <t-textarea
            v-model="form.reason"
            :disabled="busy || Boolean(createdDraft)"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="填写本次付款事由"
          />
        </label>
      </div>

      <section class="gp-payment-dialog__attachments">
        <div class="gp-payment-dialog__attachments-head">
          <div class="gp-payment-dialog__attachments-title">
            <span class="gp-payment-dialog__label">付款依据附件（选填）</span>
            <span class="gp-payment-dialog__hint">
              支持图片、PDF 或 Word/Excel 文件，可多选，{{ SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitText }}；不传也可直接保存或提交
            </span>
          </div>
          <t-upload
            :model-value="[]"
            theme="custom"
            :auto-upload="false"
            multiple
            :disabled="busy"
            :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
            @change="handleAttachmentSelect"
          >
            <t-button
              variant="outline"
              size="small"
              :disabled="busy"
            >
              添加附件
            </t-button>
          </t-upload>
        </div>

        <t-alert
          v-if="uploadProgress"
          theme="info"
          :message="uploadProgress"
        />

        <ul
          v-if="pendingAttachments.length"
          class="gp-payment-dialog__attachment-list"
        >
          <li
            v-for="item in pendingAttachments"
            :key="item.id"
            class="gp-payment-dialog__attachment-item"
          >
            <div class="gp-payment-dialog__attachment-meta">
              <span class="gp-payment-dialog__attachment-name">{{ item.file.name }}</span>
              <span class="gp-payment-dialog__attachment-size">{{ formatFileSize(item.file.size) }}</span>
              <t-tag
                v-if="item.uploaded"
                theme="success"
                variant="light"
                size="small"
              >
                已绑定
              </t-tag>
            </div>
            <t-popconfirm
              v-if="!item.uploaded"
              theme="danger"
              content="确认移除该附件？"
              confirm-btn="确认移除"
              cancel-btn="取消"
              @confirm="removeAttachment(item.id)"
            >
              <t-button
                size="small"
                variant="text"
                theme="danger"
                :disabled="busy"
              >
                移除
              </t-button>
            </t-popconfirm>
          </li>
        </ul>
      </section>
    </div>

    <template #footer>
      <div class="gp-payment-dialog__footer">
        <t-button
          variant="outline"
          :disabled="busy"
          @click="handleClose"
        >
          取消
        </t-button>
        <t-button
          variant="outline"
          :loading="busy && submitMode === 'draft'"
          :disabled="busy"
          @click="savePayment(false)"
        >
          保存为草稿
        </t-button>
        <t-button
          theme="primary"
          :loading="busy && submitMode === 'submit'"
          :disabled="busy"
          @click="savePayment(true)"
        >
          直接提交付款审批
        </t-button>
      </div>
    </template>
  </t-dialog>
</template>

<style scoped>
.gp-payment-dialog__body {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.gp-payment-dialog__summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
}

.gp-payment-dialog__summary-item {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.gp-payment-dialog__summary-item dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.gp-payment-dialog__summary-item dd {
  margin: 0;
  font-size: var(--jg-font-size-subtitle);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.gp-payment-dialog__summary-item--exhausted {
  border-color: var(--jg-color-warning);
  background: var(--jg-color-bg-warning-soft);
}

.gp-payment-dialog__summary-item--exhausted dd {
  color: var(--jg-status-warning-ink);
}

.gp-payment-dialog__draft-recovery {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: 1px solid var(--jg-color-border-strong);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.gp-payment-dialog__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  min-width: 0;
}

.gp-payment-dialog__field {
  display: grid;
  gap: var(--jg-space-xs);
  align-content: start;
  min-width: 0;
}

.gp-payment-dialog__field--full {
  grid-column: 1 / -1;
}

.gp-payment-dialog__label {
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.gp-payment-dialog__req {
  margin-left: var(--jg-space-xs);
  font-style: normal;
  color: var(--jg-color-danger);
}

.gp-payment-dialog__attachments {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: 1px dashed var(--jg-color-border-strong);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.gp-payment-dialog__attachments-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.gp-payment-dialog__attachments-title {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.gp-payment-dialog__hint {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.gp-payment-dialog__attachment-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: var(--jg-space-xs);
}

.gp-payment-dialog__attachment-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-panel);
}

.gp-payment-dialog__attachment-meta {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
  flex-wrap: wrap;
}

.gp-payment-dialog__attachment-name {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.gp-payment-dialog__attachment-size {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  white-space: nowrap;
}

.gp-payment-dialog__footer {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .gp-payment-dialog__summary,
  .gp-payment-dialog__grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .gp-payment-dialog__footer {
    flex-direction: column-reverse;
    align-items: stretch;
  }

  .gp-payment-dialog__footer :deep(.t-button) {
    width: 100%;
  }
}
</style>
