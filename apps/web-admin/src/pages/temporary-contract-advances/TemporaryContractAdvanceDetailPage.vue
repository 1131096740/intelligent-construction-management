<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import {
  TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS,
  type TemporaryAdvanceExpenseCategoryCode,
  type TemporaryContractAdvanceDetailReadModel
} from "@jiangkong/shared-domain";
import {
  abandonTemporaryContractAdvance,
  bindTemporaryContractAdvanceToContract,
  fetchTemporaryContractAdvanceDetail,
  recordTemporaryContractAdvanceExecution,
  recordTemporaryContractAdvanceRefund,
  requestTemporaryContractAdvanceExpenseConversion,
  reviewTemporaryContractAdvanceApproval,
  reviewTemporaryContractAdvanceExpenseConversion,
  reviseTemporaryContractAdvance,
  uploadTemporaryContractAdvanceAttachment,
  uploadTemporaryContractAdvanceVoucher,
  withdrawTemporaryContractAdvanceApproval
} from "../../api/temporary-contract-advance.api";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import MoneyInput from "../../components/MoneyInput.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { centsTextToYuanText, formatCentsDisplay, yuanTextToCentsText } from "../../lib/money";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";

const route = useRoute();
const router = useRouter();

const advanceId = computed(() => String(route.params.advanceId ?? ""));
const loading = ref(false);
const loadError = ref("");
const feedbackSuccess = ref("");
const feedbackError = ref("");
const detail = ref<TemporaryContractAdvanceDetailReadModel | null>(null);

const item = computed(() => detail.value?.item ?? null);
usePageTitle(
  () =>
    item.value
      ? buildRecordPageTitle({
          code: item.value.code,
          name: item.value.payeeNameSnapshot,
          fallback: "待补合同暂付款详情"
        })
      : "待补合同暂付款详情",
  { fallback: "待补合同暂付款详情" }
);
const approval = computed(() => detail.value?.approval ?? null);
const capabilities = computed(() => detail.value?.capabilities ?? null);
const hasOpenClosureBalance = computed(() => {
  if (!item.value) return false;
  return BigInt(item.value.availableForClosureCents) > 0n;
});
const hasPaidAmount = computed(() => {
  if (!item.value) return false;
  return BigInt(item.value.paidAmountCents) > 0n;
});
const remainingPayableCents = computed(() => {
  if (!item.value) return "0";
  const approved = BigInt(item.value.approvedAmountCents ?? item.value.requestedAmountCents);
  const paid = BigInt(item.value.paidAmountCents);
  return (approved > paid ? approved - paid : 0n).toString();
});
const isFinalApprovalNode = computed(() => {
  if (!approval.value) return false;
  return approval.value.currentNodeIndex + 1 >= approval.value.nodes.length;
});

function centsToPlainYuan(cents: string): string {
  return centsTextToYuanText(cents).replaceAll(",", "");
}

function statusTagTheme(status: string): "default" | "primary" | "warning" | "danger" | "success" {
  switch (status) {
    case "approval_pending":
      return "primary";
    case "returned_for_revision":
    case "approved_pending_payment":
    case "partially_paid":
      return "warning";
    case "paid_open":
      return "primary";
    case "closed":
    case "approved":
      return "success";
    case "rejected":
    case "abandoned":
    case "withdrawn":
      return "danger";
    default:
      return "default";
  }
}

function nodeStatusLabel(status: "pending" | "current" | "approved" | "rejected"): string {
  switch (status) {
    case "approved":
      return "已通过";
    case "current":
      return "当前节点";
    case "rejected":
      return "已驳回";
    default:
      return "待审批";
  }
}

function nodeStatusTheme(
  status: "pending" | "current" | "approved" | "rejected"
): "default" | "primary" | "warning" | "danger" | "success" {
  switch (status) {
    case "approved":
      return "success";
    case "current":
      return "primary";
    case "rejected":
      return "danger";
    default:
      return "default";
  }
}

function actionLabel(action: string): string {
  switch (action) {
    case "approve":
      return "同意";
    case "return_to_applicant":
      return "退回修订";
    case "reject":
      return "驳回";
    case "withdraw":
      return "撤回";
    default:
      return action;
  }
}

function clearFeedback() {
  feedbackSuccess.value = "";
  feedbackError.value = "";
}

async function loadDetail() {
  if (!advanceId.value) return;
  loading.value = true;
  loadError.value = "";
  try {
    const data = await fetchTemporaryContractAdvanceDetail(advanceId.value);
    detail.value = data;
    syncFormDefaults(data);
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "加载待补合同暂付款详情失败");
  } finally {
    loading.value = false;
  }
}

function syncFormDefaults(data: TemporaryContractAdvanceDetailReadModel) {
  const today = new Date().toISOString().slice(0, 10);
  // Revise defaults
  reviseSummary.value = data.item.expectedContractSummary;
  reviseUrgencyReason.value = data.item.urgencyReason;
  reviseExpectedSignDate.value = data.item.expectedSignDate;
  reviseAmountYuan.value = centsToPlainYuan(data.item.requestedAmountCents);
  reviseAttachments.value = data.attachments.map((a) => ({
    id: a.fileId,
    originalName: a.originalName
  }));

  // Approval defaults
  approveAmountYuan.value = centsToPlainYuan(data.item.requestedAmountCents);

  // Execution defaults
  const approved = BigInt(data.item.approvedAmountCents ?? data.item.requestedAmountCents);
  const paid = BigInt(data.item.paidAmountCents);
  const unpaid = approved > paid ? approved - paid : 0n;
  execAmountYuan.value = unpaid > 0n ? centsToPlainYuan(unpaid.toString()) : "";
  if (!execPaidAt.value) execPaidAt.value = today;

  // Bind contract defaults
  if (data.bindableContracts.length && !data.bindableContracts.some((c) => c.contractId === bindContractId.value)) {
    bindContractId.value = data.bindableContracts[0].contractId;
  }
  const available = BigInt(data.item.availableForClosureCents);
  bindAmountYuan.value = available > 0n ? centsToPlainYuan(available.toString()) : "";

  // Refund defaults
  const refundableExec = data.executions.find((e) => BigInt(e.refundableAmountCents) > 0n);
  refundExecutionId.value = refundableExec?.id ?? "";
  refundAmountYuan.value = refundableExec
    ? centsToPlainYuan(refundableExec.refundableAmountCents)
    : "";
  if (!refundReceivedAt.value) refundReceivedAt.value = today;

  // Expense conversion defaults
  expenseAmountYuan.value = available > 0n ? centsToPlainYuan(available.toString()) : "";
}

async function downloadTemporaryAdvanceFileWithCapability(
  fileId: string,
  downloadReason: string
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前账号无权下载该文件");
  return downloadPrivateFileByTicket(fileId, { downloadReason });
}

async function handleDownloadFile(fileId: string, reason: string) {
  clearFeedback();
  try {
    await downloadTemporaryAdvanceFileWithCapability(fileId, reason);
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "下载文件失败");
  }
}

// ------------------------------------------------------------------
// Revise & Abandon (when returned_for_revision)
// ------------------------------------------------------------------
const reviseSummary = ref("");
const reviseUrgencyReason = ref("");
const reviseExpectedSignDate = ref("");
const reviseAmountYuan = ref("");
const reviseAttachments = ref<Array<{ id: string; originalName: string }>>([]);
const reviseUploading = ref(false);
const reviseSubmitting = ref(false);

async function handleReviseAttachmentUpload(files: UploadFile[]) {
  if (!capabilities.value?.canRevise || !files.length || !item.value) return;
  reviseUploading.value = true;
  clearFeedback();
  try {
    for (const file of files) {
      if (!file.raw) continue;
      const uploaded = await uploadTemporaryContractAdvanceAttachment(
        item.value.projectId,
        file.raw,
        file.name || file.raw.name || "急付附件"
      );
      if (!reviseAttachments.value.some((a) => a.id === uploaded.id)) {
        reviseAttachments.value.push({ id: uploaded.id, originalName: uploaded.originalName });
      }
    }
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "上传附件失败");
  } finally {
    reviseUploading.value = false;
  }
}

async function submitRevision() {
  if (!capabilities.value?.canRevise || !item.value) return;
  clearFeedback();
  let requestedAmountCents: string;
  try {
    requestedAmountCents = yuanTextToCentsText(reviseAmountYuan.value.trim());
    if (BigInt(requestedAmountCents) <= 0n) throw new Error("申请金额必须大于 0 元");
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "请填写正确的申请金额");
    return;
  }
  reviseSubmitting.value = true;
  try {
    await reviseTemporaryContractAdvance(item.value.id, {
      expectedUpdatedAt: item.value.updatedAt,
      expectedContractSummary: reviseSummary.value.trim(),
      urgencyReason: reviseUrgencyReason.value.trim(),
      expectedSignDate: reviseExpectedSignDate.value.trim(),
      requestedAmountCents,
      attachmentFileIds: reviseAttachments.value.map((a) => a.id)
    });
    feedbackSuccess.value = "已重新提交四级特批审批。";
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "重新提交失败");
  } finally {
    reviseSubmitting.value = false;
  }
}

const abandonDialogVisible = ref(false);
const abandonLoading = ref(false);
const abandonError = ref("");

async function confirmAbandon(values: { reason: string }) {
  if (!capabilities.value?.canAbandon || !item.value) return;
  abandonLoading.value = true;
  abandonError.value = "";
  try {
    await abandonTemporaryContractAdvance(item.value.id, {
      expectedUpdatedAt: item.value.updatedAt,
      reason: values.reason
    });
    abandonDialogVisible.value = false;
    feedbackSuccess.value = "已放弃本次未签合同急付申请。";
    await loadDetail();
  } catch (error) {
    abandonError.value = formatUnknownApiError(error, "放弃申请失败");
  } finally {
    abandonLoading.value = false;
  }
}

// ------------------------------------------------------------------
// 4-Node Main Approval & Withdraw
// ------------------------------------------------------------------
const approveComment = ref("");
const approveAmountYuan = ref("");
const approveSelfReason = ref("");
const approveSelfPassword = ref("");
const approveSubmitting = ref(false);

async function submitMainApproval(decision: "approve" | "return_to_applicant" | "reject") {
  if (!item.value || !approval.value || !approval.value.canApprove) return;
  clearFeedback();
  if ((decision === "return_to_applicant" || decision === "reject") && !approveComment.value.trim()) {
    feedbackError.value = "退回修订或驳回时请填写明确的审批意见。";
    return;
  }
  let approvedAmountCents: string | undefined;
  if (decision === "approve" && isFinalApprovalNode.value && approveAmountYuan.value.trim()) {
    try {
      approvedAmountCents = yuanTextToCentsText(approveAmountYuan.value.trim());
    } catch (error) {
      feedbackError.value = formatUnknownApiError(error, "批准金额格式不正确");
      return;
    }
  }
  approveSubmitting.value = true;
  try {
    await reviewTemporaryContractAdvanceApproval(item.value.id, {
      decision,
      expectedUpdatedAt: item.value.updatedAt,
      expectedApprovalInstanceId: approval.value.instanceId,
      expectedNodeIndex: approval.value.currentNodeIndex,
      expectedApprovalUpdatedAt: approval.value.updatedAt,
      ...(approvedAmountCents ? { approvedAmountCents } : {}),
      ...(approveComment.value.trim() ? { comment: approveComment.value.trim() } : {}),
      ...(approval.value.requiresSelfReviewConfirmation && approveSelfReason.value.trim()
        ? { selfReviewReason: approveSelfReason.value.trim() }
        : {}),
      ...(approval.value.requiresSelfReviewConfirmation && approveSelfPassword.value
        ? { confirmationPassword: approveSelfPassword.value }
        : {})
    });
    approveComment.value = "";
    approveSelfReason.value = "";
    approveSelfPassword.value = "";
    feedbackSuccess.value =
      decision === "approve"
        ? "已办理审批同意。"
        : decision === "return_to_applicant"
          ? "已退回经办人修订。"
          : "已驳回本次申请。";
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "办理审批失败");
  } finally {
    approveSubmitting.value = false;
  }
}

const withdrawSubmitting = ref(false);
async function handleWithdrawApproval() {
  if (!item.value || !approval.value || !approval.value.canWithdraw) return;
  clearFeedback();
  withdrawSubmitting.value = true;
  try {
    await withdrawTemporaryContractAdvanceApproval(item.value.id, approval.value.instanceId);
    feedbackSuccess.value = "已撤回审批，单据退回为待修订状态。";
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "撤回审批失败");
  } finally {
    withdrawSubmitting.value = false;
  }
}

// ------------------------------------------------------------------
// Finance Payment Execution
// ------------------------------------------------------------------
const execPaidAt = ref("");
const execAmountYuan = ref("");
const execVoucher = ref<{ id: string; originalName: string } | null>(null);
const execNote = ref("");
const execUploading = ref(false);
const execDialogVisible = ref(false);
const execSubmitting = ref(false);
const execDialogError = ref("");

async function handleExecVoucherUpload(files: UploadFile[]) {
  const first = files[0];
  if (!capabilities.value?.canExecute || !first?.raw || !item.value) return;
  execUploading.value = true;
  clearFeedback();
  try {
    const uploaded = await uploadTemporaryContractAdvanceVoucher(
      item.value.id,
      first.raw,
      first.name || first.raw.name || "银行打款回单"
    );
    execVoucher.value = { id: uploaded.id, originalName: uploaded.originalName };
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "上传银行打款凭证失败");
  } finally {
    execUploading.value = false;
  }
}

function openExecConfirmDialog() {
  clearFeedback();
  execDialogError.value = "";
  if (!execPaidAt.value.trim()) {
    feedbackError.value = "请选择实际付款日期。";
    return;
  }
  if (!execVoucher.value) {
    feedbackError.value = "请先上传银行打款回单凭证。";
    return;
  }
  try {
    const cents = yuanTextToCentsText(execAmountYuan.value.trim());
    if (BigInt(cents) <= 0n) throw new Error("实付金额必须大于 0 元");
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "请填写正确的实付金额");
    return;
  }
  execDialogVisible.value = true;
}

async function confirmRecordExecution(values: { password: string }) {
  if (!capabilities.value?.canExecute || !item.value || !execVoucher.value) return;
  execSubmitting.value = true;
  execDialogError.value = "";
  try {
    const amountCents = yuanTextToCentsText(execAmountYuan.value.trim());
    await recordTemporaryContractAdvanceExecution(item.value.id, {
      expectedUpdatedAt: item.value.updatedAt,
      idempotencyKey: crypto.randomUUID(),
      amountCents,
      paidAt: execPaidAt.value.trim(),
      voucherFileId: execVoucher.value.id,
      confirmationPassword: values.password,
      ...(execNote.value.trim() ? { note: execNote.value.trim() } : {})
    });
    execDialogVisible.value = false;
    execVoucher.value = null;
    execNote.value = "";
    feedbackSuccess.value = "已登记暂付款实际支出（扣减项目资金，计入待补合同暂付往来，不提前确认项目成本）。";
    await loadDetail();
  } catch (error) {
    execDialogError.value = formatUnknownApiError(error, "登记实际付款失败");
  } finally {
    execSubmitting.value = false;
  }
}

// ------------------------------------------------------------------
// Three Closure Exits
// ------------------------------------------------------------------
const activeClosureTab = ref<"bind" | "refund" | "expense">("bind");

// Exit 1: Bind to Effective Contract
const bindContractId = ref("");
const bindAmountYuan = ref("");
const bindNote = ref("");
const bindSubmitting = ref(false);

const selectedBindContract = computed(() =>
  detail.value?.bindableContracts.find((c) => c.contractId === bindContractId.value) ?? null
);

const bindWarningPreview = computed(() => {
  const contract = selectedBindContract.value;
  if (!contract || contract.unlimitedTotal || !contract.contractAmountCents) return null;
  let incomingCents = 0n;
  try {
    incomingCents = bindAmountYuan.value.trim()
      ? BigInt(yuanTextToCentsText(bindAmountYuan.value.trim()))
      : 0n;
  } catch {
    return null;
  }
  if (incomingCents <= 0n) return null;
  const total = BigInt(contract.contractAmountCents);
  const existingAdvance = BigInt(contract.existingAdvanceOccupiedCents);
  const projectedAdvance = existingAdvance + incomingCents;
  const threshold = contract.warningThresholdAmountCents
    ? BigInt(contract.warningThresholdAmountCents)
    : (total * 30n) / 100n;
  const ratioPct = total > 0n ? Number((projectedAdvance * 10000n) / total) / 100 : 0;
  return {
    exceeds: projectedAdvance > threshold,
    ratioText: `${ratioPct.toFixed(2)}%`,
    projectedAdvanceText: formatCentsDisplay(projectedAdvance.toString()),
    thresholdText: formatCentsDisplay(threshold.toString())
  };
});

async function submitBindContract() {
  if (!capabilities.value?.canBindContract || !item.value) return;
  clearFeedback();
  const target = selectedBindContract.value;
  if (!target) {
    feedbackError.value = "请选择已生效的同项目正式合同。";
    return;
  }
  if (!bindNote.value.trim()) {
    feedbackError.value = "请填写补签合同转挂核销说明。";
    return;
  }
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(bindAmountYuan.value.trim());
    if (BigInt(amountCents) <= 0n) throw new Error("转挂金额必须大于 0 元");
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "请填写正确的转挂金额");
    return;
  }
  bindSubmitting.value = true;
  try {
    const result = await bindTemporaryContractAdvanceToContract(item.value.id, {
      expectedUpdatedAt: item.value.updatedAt,
      idempotencyKey: crypto.randomUUID(),
      contractId: target.contractId,
      contractVersionId: target.contractVersionId,
      amountCents,
      note: bindNote.value.trim()
    });
    bindNote.value = "";
    feedbackSuccess.value = result.advanceWarningExceeded
      ? "已完成补签合同转挂（累计合同预付款已超过合同额 30% 红警线，后续正式结算将自动优先抵扣）。"
      : "已完成补签合同转挂，沿用原打款凭证且不重复扣款，后续正式结算将自动优先抵扣。";
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "补签合同转挂失败");
  } finally {
    bindSubmitting.value = false;
  }
}

// Exit 2: Counterparty Refund
const refundExecutionId = ref("");
const refundReceivedAt = ref("");
const refundAmountYuan = ref("");
const refundVoucher = ref<{ id: string; originalName: string } | null>(null);
const refundReason = ref("");
const refundUploading = ref(false);
const refundDialogVisible = ref(false);
const refundSubmitting = ref(false);
const refundDialogError = ref("");

async function handleRefundVoucherUpload(files: UploadFile[]) {
  const first = files[0];
  if (!capabilities.value?.canRefund || !first?.raw || !item.value) return;
  refundUploading.value = true;
  clearFeedback();
  try {
    const uploaded = await uploadTemporaryContractAdvanceVoucher(
      item.value.id,
      first.raw,
      first.name || first.raw.name || "银行退款回单"
    );
    refundVoucher.value = { id: uploaded.id, originalName: uploaded.originalName };
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "上传银行退款回单失败");
  } finally {
    refundUploading.value = false;
  }
}

function openRefundConfirmDialog() {
  clearFeedback();
  refundDialogError.value = "";
  if (!refundExecutionId.value) {
    feedbackError.value = "请选择对应的原实付记录。";
    return;
  }
  if (!refundReceivedAt.value.trim()) {
    feedbackError.value = "请选择退款到账日期。";
    return;
  }
  if (!refundVoucher.value) {
    feedbackError.value = "请上传银行退款回单凭证。";
    return;
  }
  if (!refundReason.value.trim()) {
    feedbackError.value = "请填写对方退款核销原因。";
    return;
  }
  try {
    const cents = yuanTextToCentsText(refundAmountYuan.value.trim());
    if (BigInt(cents) <= 0n) throw new Error("退款金额必须大于 0 元");
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "请填写正确的退款金额");
    return;
  }
  refundDialogVisible.value = true;
}

async function confirmRecordRefund(values: { password: string }) {
  if (!capabilities.value?.canRefund || !item.value || !refundVoucher.value) return;
  refundSubmitting.value = true;
  refundDialogError.value = "";
  try {
    const amountCents = yuanTextToCentsText(refundAmountYuan.value.trim());
    await recordTemporaryContractAdvanceRefund(item.value.id, {
      expectedUpdatedAt: item.value.updatedAt,
      idempotencyKey: crypto.randomUUID(),
      executionId: refundExecutionId.value,
      amountCents,
      receivedAt: refundReceivedAt.value.trim(),
      voucherFileId: refundVoucher.value.id,
      reason: refundReason.value.trim(),
      confirmationPassword: values.password
    });
    refundDialogVisible.value = false;
    refundVoucher.value = null;
    refundReason.value = "";
    feedbackSuccess.value = "已登记对方退款核销，项目可用资金已同步恢复。";
    await loadDetail();
  } catch (error) {
    refundDialogError.value = formatUnknownApiError(error, "登记退款核销失败");
  } finally {
    refundSubmitting.value = false;
  }
}

// Exit 3: Convert to Non-Contract Project Expense
const expenseCategory = ref<TemporaryAdvanceExpenseCategoryCode>("temporary_service");
const expenseAmountYuan = ref("");
const expenseReason = ref("");
const expenseRequestSubmitting = ref(false);
const expenseReviewComments = ref<Record<string, string>>({});
const expenseReviewSelfReasons = ref<Record<string, string>>({});
const expenseReviewPasswords = ref<Record<string, string>>({});
const expenseReviewBusyId = ref("");

async function submitExpenseConversionRequest() {
  if (!capabilities.value?.canRequestExpenseConversion || !item.value) return;
  clearFeedback();
  if (!expenseReason.value.trim()) {
    feedbackError.value = "请填写不再补签合同、转为无合同项目费用的原因。";
    return;
  }
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(expenseAmountYuan.value.trim());
    if (BigInt(amountCents) <= 0n) throw new Error("转费用金额必须大于 0 元");
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "请填写正确的转费用金额");
    return;
  }
  expenseRequestSubmitting.value = true;
  try {
    await requestTemporaryContractAdvanceExpenseConversion(item.value.id, {
      expectedUpdatedAt: item.value.updatedAt,
      idempotencyKey: crypto.randomUUID(),
      amountCents,
      costCategoryCode: expenseCategory.value,
      reason: expenseReason.value.trim()
    });
    expenseReason.value = "";
    feedbackSuccess.value = "已发起转为无合同费用申请，进入「财务主管 → 董事长/总经理」二级审批。";
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "发起转无合同费用申请失败");
  } finally {
    expenseRequestSubmitting.value = false;
  }
}

async function submitExpenseConversionApproval(
  conv: TemporaryContractAdvanceDetailReadModel["expenseConversions"][number],
  decision: "approve" | "reject"
) {
  if (!item.value || !conv.approval || !conv.approval.canApprove) return;
  clearFeedback();
  const comment = (expenseReviewComments.value[conv.id] ?? "").trim();
  if (decision === "reject" && !comment) {
    feedbackError.value = "驳回转无合同费用申请时请填写审批意见。";
    return;
  }
  expenseReviewBusyId.value = conv.id;
  try {
    await reviewTemporaryContractAdvanceExpenseConversion(item.value.id, conv.id, {
      decision,
      expectedConversionUpdatedAt: conv.updatedAt,
      expectedApprovalInstanceId: conv.approval.instanceId,
      expectedNodeIndex: conv.approval.currentNodeIndex,
      expectedApprovalUpdatedAt: conv.approval.updatedAt,
      ...(comment ? { comment } : {}),
      ...(conv.approval.requiresSelfReviewConfirmation &&
      (expenseReviewSelfReasons.value[conv.id] ?? "").trim()
        ? { selfReviewReason: expenseReviewSelfReasons.value[conv.id].trim() }
        : {}),
      ...(conv.approval.requiresSelfReviewConfirmation && expenseReviewPasswords.value[conv.id]
        ? { confirmationPassword: expenseReviewPasswords.value[conv.id] }
        : {})
    });
    feedbackSuccess.value =
      decision === "approve"
        ? "已办理转无合同费用审批同意。"
        : "已驳回转无合同费用申请，金额已释放回未核销余额。";
    await loadDetail();
  } catch (error) {
    feedbackError.value = formatUnknownApiError(error, "办理转费用审批失败");
  } finally {
    expenseReviewBusyId.value = "";
  }
}

watch(advanceId, () => {
  void loadDetail();
});

onMounted(() => {
  void loadDetail();
});
</script>

<template>
  <div class="temp-detail-page">
    <header class="temp-detail-header">
      <div class="temp-detail-header__left">
        <t-button
          variant="outline"
          size="small"
          @click="router.push('/待补合同暂付款')"
        >
          返回台账
        </t-button>
        <div v-if="item">
          <div class="temp-detail-header__title-row">
            <h1 class="temp-detail-header__title">
              {{ item.code }}
            </h1>
            <t-tag
              :theme="item.isOverdue ? 'danger' : statusTagTheme(item.status)"
              variant="light"
            >
              {{ item.statusLabel }}
            </t-tag>
            <t-tag
              v-if="item.isOverdue"
              theme="danger"
              variant="dark"
            >
              超期 {{ item.overdueDays }} 天未补签
            </t-tag>
          </div>
          <p class="temp-detail-header__subtitle">
            {{ item.projectCode }} {{ item.projectName }} · 收款方：{{ item.payeeNameSnapshot }}
          </p>
        </div>
      </div>
      <div class="temp-detail-header__actions">
        <t-button
          variant="outline"
          :loading="loading"
          @click="loadDetail"
        >
          刷新
        </t-button>
      </div>
    </header>

    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    />
    <t-alert
      v-if="feedbackSuccess"
      theme="success"
      :message="feedbackSuccess"
      close
      @close="feedbackSuccess = ''"
    />
    <t-alert
      v-if="feedbackError"
      theme="error"
      :message="feedbackError"
      close
      @close="feedbackError = ''"
    />

    <template v-if="detail && item">
      <!-- Overdue Red Alert Banner -->
      <t-alert
        v-if="item.isOverdue || detail.sameProjectOverdueWarning?.hasOverdue"
        theme="error"
        title="超期未补签合同红警（本项目同收款方已触发拦截）"
        :message="
          item.isOverdue
            ? `本笔暂付款预计补签合同日为 ${item.expectedSignDate}，已超期 ${item.overdueDays} 天，当前未核销余额 ${formatCentsDisplay(item.openBalanceCents)}。在未通过「补签合同转挂 / 对方退款 / 转无合同费用」彻底核销前，系统将拦截本项目对「${item.payeeNameSnapshot}」的新增未签合同急付。`
            : detail.sameProjectOverdueWarning?.message
        "
      />

      <!-- 6-Metric Financial Summary -->
      <section class="temp-detail-metrics">
        <t-card :bordered="true">
          <div class="metric__label">
            申请 / 批准金额
          </div>
          <div class="metric__value">
            {{ formatCentsDisplay(item.approvedAmountCents ?? item.requestedAmountCents) }}
          </div>
          <div
            v-if="item.approvedAmountCents && item.approvedAmountCents !== item.requestedAmountCents"
            class="metric__sub"
          >
            原申请 {{ formatCentsDisplay(item.requestedAmountCents) }}
          </div>
        </t-card>

        <t-card :bordered="true">
          <div class="metric__label">
            财务已实付
          </div>
          <div class="metric__value">
            {{ formatCentsDisplay(item.paidAmountCents) }}
          </div>
          <div class="metric__sub">
            实付计往来，不提前计成本
          </div>
        </t-card>

        <t-card :bordered="true">
          <div class="metric__label">
            已转挂正式合同
          </div>
          <div class="metric__value">
            {{ formatCentsDisplay(item.convertedAmountCents) }}
          </div>
          <div class="metric__sub">
            后续结算自动优先抵扣
          </div>
        </t-card>

        <t-card :bordered="true">
          <div class="metric__label">
            对方已退款核销
          </div>
          <div class="metric__value">
            {{ formatCentsDisplay(item.refundedAmountCents) }}
          </div>
          <div class="metric__sub">
            已恢复项目可用资金
          </div>
        </t-card>

        <t-card :bordered="true">
          <div class="metric__label">
            已转无合同费用
          </div>
          <div class="metric__value">
            {{ formatCentsDisplay(item.expenseConvertedAmountCents) }}
          </div>
          <div
            v-if="item.pendingExpenseConversionAmountCents !== '0'"
            class="metric__sub"
          >
            审批中 {{ formatCentsDisplay(item.pendingExpenseConversionAmountCents) }}
          </div>
        </t-card>

        <t-card
          :bordered="true"
          :class="{ 'metric-card--danger': item.isOverdue && item.openBalanceCents !== '0' }"
        >
          <div class="metric__label">
            未核销余额
          </div>
          <div
            class="metric__value"
            :class="{ 'text-danger': item.isOverdue && item.openBalanceCents !== '0' }"
          >
            {{ formatCentsDisplay(item.openBalanceCents) }}
          </div>
          <div class="metric__sub">
            当前可办理核销 {{ formatCentsDisplay(item.availableForClosureCents) }}
          </div>
        </t-card>
      </section>

      <!-- Basic Info & Attachments -->
      <t-card
        :bordered="true"
        title="急付基本资料与依据附件"
      >
        <div class="info-grid">
          <div class="info-cell">
            <span class="info-cell__label">所属项目</span>
            <span class="info-cell__value">{{ item.projectCode }} {{ item.projectName }}</span>
          </div>
          <div class="info-cell">
            <span class="info-cell__label">我方付款主体</span>
            <span class="info-cell__value">{{ item.payerCompanyNameSnapshot }}</span>
          </div>
          <div class="info-cell">
            <span class="info-cell__label">收款方</span>
            <span class="info-cell__value">
              {{ item.payeeNameSnapshot }}
              <template v-if="item.payeeCreditCodeSnapshot">
                （{{ item.payeeCreditCodeSnapshot }}）
              </template>
            </span>
          </div>
          <div class="info-cell">
            <span class="info-cell__label">预计补签合同日期</span>
            <span
              class="info-cell__value"
              :class="{ 'text-danger': item.isOverdue }"
            >
              {{ item.expectedSignDate }}
              <template v-if="item.isOverdue">（已超期 {{ item.overdueDays }} 天）</template>
            </span>
          </div>
          <div class="info-cell">
            <span class="info-cell__label">收款账户信息</span>
            <span class="info-cell__value">
              {{ detail.payeeBankName || "未填开户行" }} / {{ detail.payeeBankAccount || "未填账号" }}
            </span>
          </div>
          <div class="info-cell">
            <span class="info-cell__label">发起经办人</span>
            <span class="info-cell__value">{{ item.applicantName }}</span>
          </div>
          <div class="info-cell info-cell--full">
            <span class="info-cell__label">拟签合同事项</span>
            <span class="info-cell__value">{{ item.expectedContractSummary }}</span>
          </div>
          <div class="info-cell info-cell--full">
            <span class="info-cell__label">未签合同急付原因</span>
            <span class="info-cell__value">{{ item.urgencyReason }}</span>
          </div>
        </div>

        <div class="attachments-section">
          <div class="section-subtitle">
            急付依据附件（{{ detail.attachments.length }} 份）
          </div>
          <div class="file-chip-list">
            <t-button
              v-for="att in detail.attachments"
              :key="att.id"
              variant="outline"
              size="small"
              @click="handleDownloadFile(att.fileId, `下载待补合同暂付款 ${item.code} 依据附件`)"
            >
              下载：{{ att.originalName }}
            </t-button>
          </div>
        </div>
      </t-card>

      <!-- Returned for Revision Panel -->
      <t-card
        v-if="capabilities?.canRevise || capabilities?.canAbandon"
        :bordered="true"
        title="退回修订与重新提交"
      >
        <div class="panel-form">
          <div class="field-group">
            <span class="field-label">拟签合同事项</span>
            <t-input v-model="reviseSummary" />
          </div>
          <div class="field-group">
            <span class="field-label">急付原因</span>
            <t-textarea
              v-model="reviseUrgencyReason"
              :autosize="{ minRows: 2, maxRows: 4 }"
            />
          </div>
          <div class="two-col">
            <div class="field-group">
              <span class="field-label">预计补签合同日期</span>
              <t-date-picker
                v-model="reviseExpectedSignDate"
                value-type="YYYY-MM-DD"
              />
            </div>
            <MoneyInput
              v-model="reviseAmountYuan"
              label="修订后申请金额"
              required
            />
          </div>
          <div class="field-group">
            <span class="field-label">急付依据附件</span>
            <t-upload
              :model-value="[]"
              theme="custom"
              :auto-upload="false"
              multiple
              :disabled="reviseUploading"
              @change="handleReviseAttachmentUpload"
            >
              <t-button
                variant="outline"
                size="small"
                :loading="reviseUploading"
              >
                补充上传附件
              </t-button>
            </t-upload>
            <div class="file-chip-list">
              <t-tag
                v-for="att in reviseAttachments"
                :key="att.id"
                closable
                variant="light"
                theme="primary"
                @close="reviseAttachments = reviseAttachments.filter((a) => a.id !== att.id)"
              >
                {{ att.originalName }}
              </t-tag>
            </div>
          </div>
          <div class="action-row">
            <t-button
              v-if="capabilities?.canRevise"
              theme="primary"
              :loading="reviseSubmitting"
              @click="submitRevision"
            >
              保存修改并重新提交四级特批
            </t-button>
            <t-button
              v-if="capabilities?.canAbandon"
              theme="danger"
              variant="outline"
              @click="abandonDialogVisible = true"
            >
              放弃本次申请
            </t-button>
          </div>
        </div>
      </t-card>

      <!-- 4-Node Serial Approval Card -->
      <t-card
        v-if="approval"
        :bordered="true"
        title="四岗位特批审批进度（项目经理 → 合同部主管 → 财务主管 → 董事长/总经理）"
      >
        <div class="approval-nodes">
          <div
            v-for="node in approval.nodes"
            :key="node.index"
            class="approval-node-pill"
          >
            <span class="approval-node-pill__name">{{ node.index + 1 }}. {{ node.name }}</span>
            <t-tag
              :theme="nodeStatusTheme(node.status)"
              variant="light"
              size="small"
            >
              {{ nodeStatusLabel(node.status) }}
            </t-tag>
          </div>
        </div>

        <div
          v-if="approval.canApprove || approval.canWithdraw"
          class="approval-action-box"
        >
          <template v-if="approval.canApprove">
            <div class="section-subtitle">
              当前办理节点：{{ approval.currentNodeName }}
            </div>
            <div
              v-if="isFinalApprovalNode"
              class="two-col"
            >
              <MoneyInput
                v-model="approveAmountYuan"
                label="最终批准金额（可调减，不可高于申请额）"
              />
            </div>
            <div class="field-group">
              <span class="field-label">审批意见（同意可选，退回或驳回必填）</span>
              <t-textarea
                v-model="approveComment"
                placeholder="填写审批意见或补签管控要求"
                :autosize="{ minRows: 2, maxRows: 4 }"
              />
            </div>
            <template v-if="approval.requiresSelfReviewConfirmation">
              <t-alert
                theme="warning"
                title="自审确认要求"
                message="您同时是本单发起人与当前最终审批人，须填写自审原因并输入登录密码确认。"
              />
              <div class="two-col">
                <div class="field-group">
                  <span class="field-label">自审原因</span>
                  <t-input
                    v-model="approveSelfReason"
                    placeholder="填写自审说明"
                  />
                </div>
                <div class="field-group">
                  <span class="field-label">当前登录密码</span>
                  <t-input
                    v-model="approveSelfPassword"
                    type="password"
                    placeholder="输入登录密码确认"
                  />
                </div>
              </div>
            </template>
            <div class="action-row">
              <t-button
                theme="primary"
                :loading="approveSubmitting"
                @click="submitMainApproval('approve')"
              >
                同意通过
              </t-button>
              <t-button
                v-if="approval.canReturn"
                theme="warning"
                variant="outline"
                :loading="approveSubmitting"
                @click="submitMainApproval('return_to_applicant')"
              >
                退回修订
              </t-button>
              <t-button
                v-if="approval.canReject"
                theme="danger"
                variant="outline"
                :loading="approveSubmitting"
                @click="submitMainApproval('reject')"
              >
                驳回申请
              </t-button>
            </div>
          </template>

          <div
            v-if="approval.canWithdraw"
            class="action-row"
          >
            <t-button
              variant="outline"
              :loading="withdrawSubmitting"
              @click="handleWithdrawApproval"
            >
              撤回审批（退回修订）
            </t-button>
          </div>
        </div>

        <div
          v-if="approval.logs.length"
          class="log-list"
        >
          <div class="section-subtitle">
            审批留痕
          </div>
          <div
            v-for="log in approval.logs"
            :key="log.id"
            class="log-row"
          >
            <strong>{{ log.actorName }}</strong>
            <t-tag
              size="small"
              variant="light"
            >
              {{ actionLabel(log.action) }}
            </t-tag>
            <span class="log-row__comment">{{ log.comment || "无备注" }}</span>
            <span class="log-row__time">{{ log.createdAt.slice(0, 19).replace("T", " ") }}</span>
          </div>
        </div>
      </t-card>

      <!-- Finance Payment Execution Card -->
      <t-card
        v-if="capabilities?.canExecute || detail.executions.length > 0"
        :bordered="true"
        title="财务实付登记与银行回单"
      >
        <div
          v-if="capabilities?.canExecute"
          class="panel-form temp-detail-gap-bottom"
        >
          <t-alert
            theme="info"
            :message="`本单剩余可实付金额 ${formatCentsDisplay(remainingPayableCents)}。财务登记实付将扣减项目可用资金并形成待补合同暂付往来，不会提前确认项目成本。`"
          />
          <div class="two-col">
            <div class="field-group">
              <span class="field-label">实际打款日期 *</span>
              <t-date-picker
                v-model="execPaidAt"
                value-type="YYYY-MM-DD"
              />
            </div>
            <MoneyInput
              v-model="execAmountYuan"
              label="本次实际付款金额"
              required
            />
          </div>
          <div class="field-group">
            <span class="field-label">银行打款回单凭证 *</span>
            <div class="upload-inline">
              <t-upload
                :model-value="[]"
                theme="custom"
                :auto-upload="false"
                :disabled="execUploading"
                @change="handleExecVoucherUpload"
              >
                <t-button
                  variant="outline"
                  :loading="execUploading"
                >
                  上传银行打款回单
                </t-button>
              </t-upload>
              <t-tag
                v-if="execVoucher"
                theme="success"
                variant="light"
              >
                已上传：{{ execVoucher.originalName }}
              </t-tag>
            </div>
          </div>
          <div class="field-group">
            <span class="field-label">打款备注（可选）</span>
            <t-input
              v-model="execNote"
              placeholder="例如：工行网银加急汇款"
              :maxlength="300"
            />
          </div>
          <div class="action-row">
            <t-button
              theme="primary"
              @click="openExecConfirmDialog"
            >
              登记实际付款
            </t-button>
          </div>
        </div>

        <div
          v-if="detail.executions.length"
          class="history-list"
        >
          <div class="section-subtitle">
            已登记银行实付（{{ detail.executions.length }} 笔）
          </div>
          <div
            v-for="exec in detail.executions"
            :key="exec.id"
            class="history-row"
          >
            <div>
              <strong>{{ formatCentsDisplay(exec.amountCents) }}</strong>
              <span class="history-row__meta">
                · 付款日 {{ exec.paidAt }} · 出纳 {{ exec.executedByName }} · 付款公司 {{ exec.companyEntityNameSnapshot }}
                <template v-if="exec.note"> · {{ exec.note }}</template>
              </span>
            </div>
            <t-button
              size="small"
              variant="text"
              theme="primary"
              @click="handleDownloadFile(exec.voucherFileId, `下载暂付款 ${item.code} 打款凭证`)"
            >
              下载凭证：{{ exec.voucherFileName }}
            </t-button>
          </div>
        </div>
      </t-card>

      <!-- Three Closure Exits Card -->
      <t-card
        v-if="hasPaidAmount"
        :bordered="true"
        title="暂付款核销闭环（三出口：补签合同转挂 / 对方退款 / 审批转无合同费用）"
      >
        <div
          v-if="hasOpenClosureBalance && (capabilities?.canBindContract || capabilities?.canRefund || capabilities?.canRequestExpenseConversion)"
          class="closure-box temp-detail-gap-bottom"
        >
          <t-tabs v-model="activeClosureTab">
            <t-tab-panel
              value="bind"
              label="出口一：补签合同转挂（主出口）"
            >
              <div
                v-if="capabilities?.canBindContract"
                class="panel-form closure-panel-body"
              >
                <t-alert
                  theme="info"
                  message="正式合同盖章生效后，可将未核销暂付款全部或部分转挂为该合同的合同预付款：沿用原银行打款凭证，绝不重复扣减资金，后续正式结算自动优先抵扣。"
                />
                <div class="field-group">
                  <span class="field-label">选择本项目同我方主体的已生效正式合同 *</span>
                  <t-select
                    v-model="bindContractId"
                    placeholder="请选择已生效合同"
                    :options="detail.bindableContracts.map((c) => ({
                      label: `${c.code} ${c.name}（相对方：${c.counterparty}，剩余可付 ${c.unlimitedTotal ? '敞口不限' : formatCentsDisplay(c.contractRemainingCents)}）`,
                      value: c.contractId
                    }))"
                  />
                </div>
                <t-alert
                  v-if="!detail.bindableContracts.length"
                  theme="warning"
                  message="当前项目下尚无同付款主体公司的已生效正式合同，请先完成正式合同签约归档生效后再回来转挂。"
                />
                <t-alert
                  v-if="bindWarningPreview?.exceeds"
                  theme="error"
                  title="合同预付款 30% 红警提示"
                  :message="`本次转挂后该合同累计预付款将达 ${bindWarningPreview.projectedAdvanceText}（占合同总额 ${bindWarningPreview.ratioText}，高于 30% 红警线 ${bindWarningPreview.thresholdText}）。系统允许在合同总额内继续转挂，但会留痕标记红警。`"
                />
                <MoneyInput
                  v-model="bindAmountYuan"
                  label="本次转挂金额（可全额或分批转挂）"
                  required
                />
                <div class="field-group">
                  <span class="field-label">转挂核销说明 *</span>
                  <t-textarea
                    v-model="bindNote"
                    placeholder="例如：正式钢材采购合同已双签归档生效，将原急付款转挂为合同预付款"
                    :maxlength="500"
                    :autosize="{ minRows: 2, maxRows: 4 }"
                  />
                </div>
                <div class="action-row">
                  <t-button
                    theme="primary"
                    :loading="bindSubmitting"
                    :disabled="!selectedBindContract"
                    @click="submitBindContract"
                  >
                    确认转挂为合同预付款
                  </t-button>
                </div>
              </div>
              <t-alert
                v-else
                theme="warning"
                class="closure-panel-body"
                message="当前账号无权执行补签合同转挂（须合同部主管、财务主管或综合部主管办理）。"
              />
            </t-tab-panel>

            <t-tab-panel
              value="refund"
              label="出口二：对方退款核销"
            >
              <div
                v-if="capabilities?.canRefund"
                class="panel-form closure-panel-body"
              >
                <t-alert
                  theme="info"
                  message="合同取消或发生多付且对方已退回银行账户时，财务凭银行退款回单登记核销，系统同步恢复项目可用资金并冲减暂付余额。"
                />
                <div class="field-group">
                  <span class="field-label">对应原实付记录 *</span>
                  <t-select
                    v-model="refundExecutionId"
                    placeholder="选择原银行打款记录"
                    :options="detail.executions
                      .filter((e) => BigInt(e.refundableAmountCents) > 0n)
                      .map((e) => ({
                        label: `${e.paidAt} 实付 ${formatCentsDisplay(e.amountCents)}（当前可退 ${formatCentsDisplay(e.refundableAmountCents)}）`,
                        value: e.id
                      }))"
                  />
                </div>
                <div class="two-col">
                  <div class="field-group">
                    <span class="field-label">退款到账日期 *</span>
                    <t-date-picker
                      v-model="refundReceivedAt"
                      value-type="YYYY-MM-DD"
                    />
                  </div>
                  <MoneyInput
                    v-model="refundAmountYuan"
                    label="本次退款金额"
                    required
                  />
                </div>
                <div class="field-group">
                  <span class="field-label">银行退款回单凭证 *</span>
                  <div class="upload-inline">
                    <t-upload
                      :model-value="[]"
                      theme="custom"
                      :auto-upload="false"
                      :disabled="refundUploading"
                      @change="handleRefundVoucherUpload"
                    >
                      <t-button
                        variant="outline"
                        :loading="refundUploading"
                      >
                        上传银行退款回单
                      </t-button>
                    </t-upload>
                    <t-tag
                      v-if="refundVoucher"
                      theme="success"
                      variant="light"
                    >
                      已上传：{{ refundVoucher.originalName }}
                    </t-tag>
                  </div>
                </div>
                <div class="field-group">
                  <span class="field-label">退款核销原因 *</span>
                  <t-textarea
                    v-model="refundReason"
                    placeholder="说明取消采购或退回多付款项的具体原因"
                    :maxlength="500"
                    :autosize="{ minRows: 2, maxRows: 4 }"
                  />
                </div>
                <div class="action-row">
                  <t-button
                    theme="primary"
                    @click="openRefundConfirmDialog"
                  >
                    确认登记退款核销
                  </t-button>
                </div>
              </div>
              <t-alert
                v-else
                theme="warning"
                class="closure-panel-body"
                message="当前账号无权登记退款核销（须财务人员、财务主管或综合部主管办理）。"
              />
            </t-tab-panel>

            <t-tab-panel
              value="expense"
              label="出口三：转为无合同费用"
            >
              <div
                v-if="capabilities?.canRequestExpenseConversion"
                class="panel-form closure-panel-body"
              >
                <t-alert
                  theme="warning"
                  message="确系临时机械台班、零星服务或点工不再补签正式合同时，可申请转为无合同项目费用。须经「财务主管 → 董事长/总经理」二级审批通过后一次性确认项目成本，不重复扣减现金。"
                />
                <div class="two-col">
                  <div class="field-group">
                    <span class="field-label">无合同项目费用类别 *</span>
                    <t-select
                      v-model="expenseCategory"
                      :options="TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS.map((o) => ({ label: o.label, value: o.value }))"
                    />
                  </div>
                  <MoneyInput
                    v-model="expenseAmountYuan"
                    label="转无合同费用金额"
                    required
                  />
                </div>
                <div class="field-group">
                  <span class="field-label">不再补签合同原因 *</span>
                  <t-textarea
                    v-model="expenseReason"
                    placeholder="说明为何不再补签正式合同，以及对应的实际施工/服务发生情况"
                    :maxlength="500"
                    :autosize="{ minRows: 2, maxRows: 4 }"
                  />
                </div>
                <div class="action-row">
                  <t-button
                    theme="primary"
                    :loading="expenseRequestSubmitting"
                    @click="submitExpenseConversionRequest"
                  >
                    提交转无合同费用审批
                  </t-button>
                </div>
              </div>
              <t-alert
                v-else
                theme="warning"
                class="closure-panel-body"
                message="当前账号无权发起转为无合同费用申请。"
              />
            </t-tab-panel>
          </t-tabs>
        </div>

        <!-- Closure History Lists -->
        <div class="closure-history-grid">
          <div class="history-list">
            <div class="section-subtitle">
              一、已转挂正式合同记录（{{ detail.contractConversions.length }} 笔）
            </div>
            <div
              v-if="!detail.contractConversions.length"
              class="empty-note"
            >
              暂无转挂记录
            </div>
            <div
              v-for="conv in detail.contractConversions"
              :key="conv.id"
              class="history-row"
            >
              <div>
                <strong>{{ formatCentsDisplay(conv.amountCents) }}</strong>
                <JgBusinessRecordLink
                  business-type="contract"
                  :record-id="conv.contractId"
                  class="inline-link"
                  :label="`${conv.contractCode} ${conv.contractName}`"
                />
                <t-tag
                  v-if="conv.advanceWarningExceeded"
                  theme="danger"
                  variant="light"
                  size="small"
                >
                  超 30% 红警
                </t-tag>
                <div class="history-row__meta">
                  {{ conv.convertedByName }} 于 {{ conv.convertedAt.slice(0, 10) }} 转挂 · {{ conv.note }}
                </div>
              </div>
            </div>
          </div>

          <div class="history-list">
            <div class="section-subtitle">
              二、已登记对方退款核销（{{ detail.refunds.length }} 笔）
            </div>
            <div
              v-if="!detail.refunds.length"
              class="empty-note"
            >
              暂无退款核销记录
            </div>
            <div
              v-for="refund in detail.refunds"
              :key="refund.id"
              class="history-row"
            >
              <div>
                <strong>{{ formatCentsDisplay(refund.amountCents) }}</strong>
                <span class="history-row__meta">
                  · 到账日 {{ refund.receivedAt }} · 登记人 {{ refund.recordedByName }} · {{ refund.reason }}
                </span>
              </div>
              <t-button
                size="small"
                variant="text"
                theme="primary"
                @click="handleDownloadFile(refund.voucherFileId, `下载暂付款 ${item.code} 退款回单`)"
              >
                下载回单：{{ refund.voucherFileName }}
              </t-button>
            </div>
          </div>

          <div class="history-list">
            <div class="section-subtitle">
              三、转为无合同费用申请（{{ detail.expenseConversions.length }} 笔）
            </div>
            <div
              v-if="!detail.expenseConversions.length"
              class="empty-note"
            >
              暂无转无合同费用记录
            </div>
            <div
              v-for="conv in detail.expenseConversions"
              :key="conv.id"
              class="expense-conv-card"
            >
              <div class="history-row">
                <div>
                  <strong>{{ conv.code }} · {{ formatCentsDisplay(conv.amountCents) }}</strong>
                  <t-tag
                    :theme="statusTagTheme(conv.status)"
                    variant="light"
                    size="small"
                    class="inline-link"
                  >
                    {{ conv.statusLabel }}
                  </t-tag>
                  <div class="history-row__meta">
                    类别：{{ conv.costCategoryLabel }} · 申请人：{{ conv.requestedByName }} · 原因：{{ conv.reason }}
                  </div>
                </div>
              </div>

              <div
                v-if="conv.approval?.canApprove"
                class="expense-review-box"
              >
                <div class="section-subtitle">
                  待办审批节点：{{ conv.approval.currentNodeName }}
                </div>
                <t-input
                  v-model="expenseReviewComments[conv.id]"
                  placeholder="填写审批意见（驳回必填）"
                />
                <div
                  v-if="conv.approval.requiresSelfReviewConfirmation"
                  class="two-col"
                >
                  <t-input
                    v-model="expenseReviewSelfReasons[conv.id]"
                    placeholder="自审原因"
                  />
                  <t-input
                    v-model="expenseReviewPasswords[conv.id]"
                    type="password"
                    placeholder="当前登录密码"
                  />
                </div>
                <div class="action-row">
                  <t-button
                    theme="primary"
                    size="small"
                    :loading="expenseReviewBusyId === conv.id"
                    @click="submitExpenseConversionApproval(conv, 'approve')"
                  >
                    同意转费用
                  </t-button>
                  <t-button
                    theme="danger"
                    variant="outline"
                    size="small"
                    :loading="expenseReviewBusyId === conv.id"
                    @click="submitExpenseConversionApproval(conv, 'reject')"
                  >
                    驳回
                  </t-button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </t-card>
    </template>

    <!-- Sensitive Confirmation Dialogs -->
    <SensitiveActionDialog
      v-model="abandonDialogVisible"
      title="确认放弃未签合同急付申请"
      description="放弃后本申请将终结归档，不可再继续提交或付款。"
      confirm-text="确认放弃"
      confirm-theme="danger"
      require-reason
      reason-label="放弃原因"
      :loading="abandonLoading"
      :error="abandonError"
      @confirm="confirmAbandon"
    />

    <SensitiveActionDialog
      v-model="execDialogVisible"
      title="确认登记实际付款"
      :description="`即将登记实付 ¥${execAmountYuan}（打款日 ${execPaidAt}）。系统将扣减项目可用资金并记录待补合同暂付往来，不提前确认项目成本。请输入当前登录密码确认。`"
      confirm-text="确认登记实付"
      require-password
      :loading="execSubmitting"
      :error="execDialogError"
      @confirm="confirmRecordExecution"
    />

    <SensitiveActionDialog
      v-model="refundDialogVisible"
      title="确认登记对方退款核销"
      :description="`即将登记对方退款 ¥${refundAmountYuan}（到账日 ${refundReceivedAt}）。系统将同步恢复项目可用资金并冲减本笔暂付款未核销余额。请输入当前登录密码确认。`"
      confirm-text="确认登记退款"
      require-password
      :loading="refundSubmitting"
      :error="refundDialogError"
      @confirm="confirmRecordRefund"
    />
  </div>
</template>

<style scoped>
.temp-detail-page {
  display: grid;
  gap: var(--jg-space-lg);
}

.temp-detail-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--jg-space-md);
}

.temp-detail-header__left {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--jg-space-md);
}

.temp-detail-header__title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.temp-detail-header__title {
  margin: 0;
  font-size: var(--jg-font-size-page-title);
  color: var(--jg-color-text-primary);
}

.temp-detail-header__subtitle {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.temp-detail-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: var(--jg-space-md);
}

.metric-card--danger {
  border-color: var(--jg-color-danger);
  background: var(--jg-color-bg-danger-soft);
}

.metric__label {
  font-size: var(--jg-font-size-summary-label);
  color: var(--jg-color-text-secondary);
}

.metric__value {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.metric__sub {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.text-danger {
  color: var(--jg-color-danger);
}

.info-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
}

.info-cell {
  display: grid;
  gap: var(--jg-space-xs);
}

.info-cell--full {
  grid-column: 1 / -1;
}

.info-cell__label {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.info-cell__value {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.attachments-section {
  margin-top: var(--jg-space-lg);
  padding-top: var(--jg-space-md);
  border-top: 1px solid var(--jg-color-border);
}

.section-subtitle {
  font-size: var(--jg-font-size-subtitle);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  margin-bottom: var(--jg-space-sm);
}

.file-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.panel-form {
  display: grid;
  gap: var(--jg-space-md);
}

.field-group {
  display: grid;
  gap: var(--jg-space-xs);
}

.field-label {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.two-col {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--jg-space-md);
}

.action-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.approval-nodes {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}

.approval-node-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.approval-node-pill__name {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-primary);
}

.approval-action-box {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
  margin-bottom: var(--jg-space-md);
}

.log-list,
.history-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.log-row,
.history-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: 1px solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.log-row__comment,
.history-row__meta {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.log-row__time {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.upload-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.temp-detail-gap-bottom {
  margin-bottom: var(--jg-space-lg);
}

.closure-panel-body {
  margin-top: var(--jg-space-md);
}

.closure-history-grid {
  display: grid;
  gap: var(--jg-space-lg);
}

.empty-note {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.inline-link {
  margin-left: var(--jg-space-sm);
}

.expense-conv-card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.expense-review-box {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border-radius: var(--jg-radius-control);
}
</style>
