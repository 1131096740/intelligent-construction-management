import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export type FinancialCorrectionDocType = "payment_request" | "payment_execution" | "settlement" | "contract";

export interface FinancialCorrectionAction {
  key: string;
  label: string;
  path: string;
  method: "page" | "api";
  enabled: boolean;
  reason?: string;
}

export interface FinancialCorrectionCapability {
  type: string;
  id: string;
  paymentId?: string;
  code?: string;
  status: string;
  title: string;
  guidance: string;
  actions: FinancialCorrectionAction[];
}

export interface PaymentExecutionOutboundLoanOffsetHint {
  id: string;
  code: string;
  counterpartyKey: string;
  borrowerName: string;
  cashPaidCents: string;
  offsetAmountCents: string;
  isCrossParty: boolean;
  isZeroCashFullOffset: boolean;
}

export interface PaymentExecutionAttachedBankFeeHint {
  id: string;
  code: string;
  amountCents: string;
  status: string;
  detailPath: string;
}

export interface PaymentRefundCapabilityExecution {
  executionId: string;
  batchLabel: string;
  paidAt: string;
  amountCents: string;
  effectivePaidAt: string;
  effectiveAmountCents: string;
  isCorrected: boolean;
  executedByUserId: string;
  executedByName: string;
  fundingAccountId: string | null;
  fundingAccountName: string | null;
  fundingAccountKind: "company" | "public_cash" | null;
  openingTreatment: string | null;
  refundedCents: string;
  refundableCents: string;
  hasPendingCorrection: boolean;
  pendingCorrectionId: string | null;
  canCorrectExecution: boolean;
  correctBlockedReason: string | null;
  canCorrectAmount: boolean;
  correctAmountBlockedReason: string | null;
  crossBalanceCorrectionBlocked: boolean;
  crossBalanceCorrectionReason: string | null;
  pendingFundBalanceReviewBlocked: boolean;
  canRefundExecution: boolean;
  refundBlockedReason: string | null;
  outboundLoanOffset: PaymentExecutionOutboundLoanOffsetHint | null;
  attachedBankFee: PaymentExecutionAttachedBankFeeHint | null;
}

export interface PaymentRefundAccountOption {
  accountId: string;
  scopeKey: string;
  name: string;
  kind: "company" | "public_cash";
  eligible: boolean;
  blockedReason: string | null;
}

export interface PaymentRefundHistoryItem {
  refundId: string;
  executionId: string;
  amountCents: string;
  receivedAt: string;
  reason: string;
  evidenceReference: string | null;
  accountId: string | null;
  accountName: string | null;
  fundRegistrationId: string | null;
  recordedByUserId: string;
  recordedByName: string;
  createdAt: string;
}

export interface PaymentRefundCapability {
  paymentId: string;
  code: string;
  status: string;
  approvedAmountCents: string;
  paidAmountCents: string;
  refundedCents: string;
  netPaidCents: string;
  canRefund: boolean;
  canCorrect: boolean;
  canConfirmCorrection: boolean;
  canRejectCorrection: boolean;
  executions: PaymentRefundCapabilityExecution[];
  refundAccounts: PaymentRefundAccountOption[];
  refunds: PaymentRefundHistoryItem[];
  roles: string[];
}

export interface PaymentExecutionCorrectionItem {
  correctionId: string;
  paymentId: string;
  code: string;
  executionId: string;
  status: "draft" | "pending_confirm" | "confirmed" | "rejected" | "abandoned" | "cancelled";
  originalAmountCents: string;
  correctedAmountCents: string;
  amountDeltaCents: string;
  originalPaidAt: string;
  correctedPaidAt: string;
  correctionReason: string;
  selfReviewReason: string | null;
  reviewNote: string | null;
  requestedByUserId: string;
  requestedByName: string | null;
  executedByUserId: string;
  executedByName: string | null;
  confirmedByUserId: string | null;
  confirmedByName: string | null;
  confirmedAt: string | null;
  rejectedByUserId: string | null;
  rejectedByName: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  fundingAccountId: string | null;
  fundingAccountName: string | null;
  fundingAccountKind: "company" | "public_cash" | null;
  openingTreatment: string | null;
  requiresSelfReview: boolean;
  canConfirm: boolean;
  canReject: boolean;
  canWithdraw?: boolean;
  canEditDraft?: boolean;
  canResubmit?: boolean;
  canAbandon?: boolean;
  fundRegistrationId: string | null;
  netPaidCents: string;
  paymentStatus: string;
  createdAt: string;
  idempotent: boolean;
}

export interface PendingPaymentCorrectionItem {
  correctionId: string;
  paymentId: string;
  code: string;
  projectId: string;
  projectName: string;
  counterpartyName: string | null;
  paymentMatter: string | null;
  executionId: string;
  status: string;
  originalAmountCents: string;
  correctedAmountCents: string;
  amountDeltaCents: string;
  originalPaidAt: string;
  correctedPaidAt: string;
  correctionReason: string;
  requestedByUserId: string;
  requestedByName: string;
  executedByUserId: string | null;
  executedByName: string | null;
  requiresSelfReview: boolean;
  fundingAccountId: string | null;
  fundingAccountName: string | null;
  fundingAccountKind: "company" | "public_cash" | null;
  openingTreatment: string | null;
  hasOutboundLoanOffset: boolean;
  createdAt: string;
  targetPath: string;
}

export interface RequestPaymentCorrectionInput {
  correctedAmountCents: string;
  correctedPaidAt: string;
  correctionReason: string;
  idempotencyKey: string;
}

export interface ConfirmPaymentCorrectionInput {
  confirmationPassword: string;
  idempotencyKey: string;
  selfReviewReason?: string;
  reviewNote?: string;
}

export interface RejectPaymentCorrectionInput {
  rejectionReason: string;
  idempotencyKey: string;
}

export interface WithdrawPaymentCorrectionInput {
  reason?: string;
}

export interface UpdatePaymentCorrectionDraftInput {
  correctedAmountCents: string;
  correctedPaidAt: string;
  correctionReason: string;
}

export interface ResubmitPaymentCorrectionInput {
  correctedAmountCents?: string;
  correctedPaidAt?: string;
  correctionReason?: string;
}

export interface AbandonPaymentCorrectionInput {
  reason?: string;
}

export interface RecordPaymentRefundInput {
  amountCents: string;
  receivedAt: string;
  reason: string;
  idempotencyKey: string;
  accountId?: string;
  evidenceReference?: string;
}

export interface RecordPaymentRefundResult {
  refundId: string;
  paymentId: string;
  code: string;
  executionId: string;
  amountCents: string;
  receivedAt: string;
  accountId: string | null;
  fundRegistrationId: string | null;
  originalPaidCents: string;
  refundedCents: string;
  netPaidCents: string;
  status: string;
  idempotent: boolean;
}

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const requestId = extractResponseRequestId(response.headers, body);
    throw new Error(extractApiErrorMessage(body, response.status, "办理失败，请稍后重试", requestId));
  }
  return response.json() as Promise<T>;
}

export async function fetchFinancialCorrectionCapability(type: FinancialCorrectionDocType, id: string) {
  return json<FinancialCorrectionCapability>(await apiFetch(
    `/payment-financial/entry/capability?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`
  ));
}

export async function fetchPaymentRefundCapability(paymentId: string) {
  return json<PaymentRefundCapability>(
    await apiFetch(`/payment-financial/payments/${encodeURIComponent(paymentId)}/refunds/capability`, {
      cache: "no-store"
    })
  );
}

export async function recordPaymentRefund(
  paymentId: string,
  executionId: string,
  input: RecordPaymentRefundInput
) {
  const payload: RecordPaymentRefundInput = {
    amountCents: input.amountCents,
    receivedAt: input.receivedAt,
    accountId: input.accountId,
    reason: input.reason,
    idempotencyKey: input.idempotencyKey,
    ...(input.evidenceReference?.trim()
      ? { evidenceReference: input.evidenceReference.trim() }
      : {})
  };
  return json<RecordPaymentRefundResult>(
    await apiFetch(
      `/payment-financial/payments/${encodeURIComponent(paymentId)}/executions/${encodeURIComponent(executionId)}/refunds`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }
    )
  );
}

export async function fetchPaymentCorrections(paymentId: string) {
  return json<{ paymentId: string; items: PaymentExecutionCorrectionItem[] }>(
    await apiFetch(`/payment-financial/payments/${encodeURIComponent(paymentId)}/corrections`, {
      cache: "no-store"
    })
  );
}

export async function requestPaymentCorrection(
  paymentId: string,
  executionId: string,
  input: RequestPaymentCorrectionInput
) {
  return json<PaymentExecutionCorrectionItem>(
    await apiFetch(
      `/payment-financial/payments/${encodeURIComponent(paymentId)}/executions/${encodeURIComponent(executionId)}/corrections`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    )
  );
}

export async function confirmPaymentCorrection(
  correctionId: string,
  input: ConfirmPaymentCorrectionInput
) {
  const payload: ConfirmPaymentCorrectionInput = {
    confirmationPassword: input.confirmationPassword,
    idempotencyKey: input.idempotencyKey,
    ...(input.selfReviewReason?.trim()
      ? { selfReviewReason: input.selfReviewReason.trim() }
      : {}),
    ...(input.reviewNote?.trim() ? { reviewNote: input.reviewNote.trim() } : {})
  };
  return json<PaymentExecutionCorrectionItem>(
    await apiFetch(`/payment-financial/corrections/${encodeURIComponent(correctionId)}/confirmation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    })
  );
}

export async function rejectPaymentCorrection(
  correctionId: string,
  input: RejectPaymentCorrectionInput
) {
  return json<PaymentExecutionCorrectionItem>(
    await apiFetch(`/payment-financial/corrections/${encodeURIComponent(correctionId)}/rejection`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    })
  );
}

export async function withdrawPaymentCorrection(
  correctionId: string,
  input: WithdrawPaymentCorrectionInput = {}
) {
  return json<PaymentExecutionCorrectionItem>(
    await apiFetch(`/payment-financial/corrections/${encodeURIComponent(correctionId)}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    })
  );
}

export async function updatePaymentCorrectionDraft(
  correctionId: string,
  input: UpdatePaymentCorrectionDraftInput
) {
  return json<PaymentExecutionCorrectionItem>(
    await apiFetch(`/payment-financial/corrections/${encodeURIComponent(correctionId)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    })
  );
}

export async function resubmitPaymentCorrection(
  correctionId: string,
  input: ResubmitPaymentCorrectionInput = {}
) {
  return json<PaymentExecutionCorrectionItem>(
    await apiFetch(`/payment-financial/corrections/${encodeURIComponent(correctionId)}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    })
  );
}

export async function abandonPaymentCorrection(
  correctionId: string,
  input: AbandonPaymentCorrectionInput = {}
) {
  return json<PaymentExecutionCorrectionItem>(
    await apiFetch(`/payment-financial/corrections/${encodeURIComponent(correctionId)}/abandon`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    })
  );
}

export async function fetchPendingPaymentCorrections() {
  return json<{ items: PendingPaymentCorrectionItem[] }>(
    await apiFetch("/payment-financial/corrections/pending", {
      cache: "no-store"
    })
  );
}
