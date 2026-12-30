import type {
  ContributorRollingPrincipalSummary,
  PrincipalContributorKind,
  RollingPrincipalOriginAllocation
} from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export type PrincipalSourceKind = "advance_receipt" | "payment_advance" | "proxy_payment";
export type PrincipalReturnAction = "approve" | "reject" | "return_to_previous" | "withdraw" | "reduce" | "save_draft" | "edit_draft" | "resubmit" | "abandon";
export interface PrincipalReturnPayment {
  id: string;
  amountYuan: string;
  paidOn: string;
  scopeKey: string;
  evidenceReference: string;
  status?: "confirmed" | "reversed";
  reversedAt?: string | null;
  reversalReason?: string | null;
  canReverse?: boolean;
  reverseBlockedReason?: string | null;
  currentAccountRegistrationId?: string | null;
  sourceAllocations: Array<{ sourceBatchId: string; sourceLabel: string; amountYuan: string }>;
}
export interface PrincipalReturnApplication {
  id: string;
  status: "draft" | "abandoned" | "pending" | "approved" | "partially_paid" | "paid" | "rejected" | "withdrawn";
  requestedYuan: string;
  approvedYuan: string | null;
  paidYuan: string;
  reason?: string;
  revision: number;
  approvalInstanceId: string | null;
  canApprove: boolean;
  approvalDuties: Array<{ nodeIndex: number; roleKeys: string[]; requiresSelfPassword: boolean }>;
  canWithdraw: boolean;
  canEditDraft?: boolean;
  canResubmit?: boolean;
  canAbandon?: boolean;
  canReduce: boolean;
  canVoidRemaining?: boolean;
  canPay: boolean;
  closedShortAt?: string | null;
  closedShortReason?: string | null;
  payments: PrincipalReturnPayment[];
}
export interface PrincipalReturnSource {
  sourceKind: PrincipalSourceKind;
  sourceId: string;
  code?: string | null;
  contributorKey?: string | null;
  contributorName: string;
  delegatedOnly?: boolean;
  projectId: string | null;
  projectName: string | null;
  principalYuan: string | null;
  originalAmountYuan?: string;
  historicalRepaidYuan?: string;
  openingTreatment?: string | null;
  paidYuan: string | null;
  reservedYuan: string | null;
  availableYuan: string | null;
  backfillAllocatedYuan?: string;
  remainingPrincipalYuan?: string;
  availableForFormalApplyYuan?: string;
  canApply: boolean;
  applications: PrincipalReturnApplication[];
}

export interface PrincipalContributorBackfillItem {
  id: string;
  code: string;
  status: string;
  revision: number;
  contributorKey: string;
  contributorKind: string;
  contributorId: string | null;
  contributorNameSnapshot: string;
  amountYuan: string;
  paidOn: string;
  paymentChannel: string;
  openingTreatment: string;
  accountNameSnapshot: string | null;
  externalChannelLabel: string | null;
  thirdPartyPayeeEnabled: boolean;
  actualPayeeName: string | null;
  thirdPartyPayeeBasis: string | null;
  createdAt: string;
  confirmedAt: string | null;
}

export interface PrincipalContributorSummary extends ContributorRollingPrincipalSummary {
  contributorKind: PrincipalContributorKind;
  contributorName: string;
  contributorId: string | null;
  totalBilateralOffsetYuan?: string;
  confirmedBilateralOffsetCount?: number;
  origins: RollingPrincipalOriginAllocation[];
  backfills: PrincipalContributorBackfillItem[];
}

type ApplyInput = { sourceKind: PrincipalSourceKind; sourceId: string; amountYuan: string; reason: string };
type ActionInput = {
  action: PrincipalReturnAction;
  expectedRevision: number;
  nodeIndex?: number;
  reason?: string;
  reducedYuan?: string;
  sourceKind?: "advance_receipt" | "payment_advance";
  sourceId?: string;
  amountYuan?: string;
};
type PayInput = {
  expectedRevision: number;
  scopeKey: string;
  expectedRegistrationId: string;
  paidOn: string;
  amountYuan: string;
  sourceAllocations: Array<{ sourceBatchId: string; amountYuan: string }>;
  evidenceReference: string;
  bankFeeCents?: string;
  directorProxyReason?: string;
  voidRemainingAfterPayment?: boolean;
  voidRemainingReason?: string;
};
export type PrincipalReturnCommand = { idempotencyKey: string } & (
  | { kind: "apply"; input: ApplyInput }
  | { kind: "act"; applicationId: string; requiresPassword: boolean; input: ActionInput }
  | { kind: "pay"; applicationId: string; input: PayInput }
);
export type PrincipalReturnReadModel = {
  items: PrincipalReturnSource[];
  payableScopeKeys: string[];
  directorProxyPayableScopeKeys?: string[];
  canReversePayment?: boolean;
  contributorSummaries?: PrincipalContributorSummary[];
};
type ReturnResult = { idempotencyKey: string } & ({ status: "recorded"; applicationId: string; paymentId?: string } | { status: "unconfirmed" });
export class PrincipalReturnApiError extends Error {
  constructor(message: string, readonly rejected: boolean) { super(message); }
}

async function result<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => null) as { code?: string; message?: string } | null;
  const requestId = extractResponseRequestId(response.headers, body);
  throw new PrincipalReturnApiError(
    extractApiErrorMessage(body, response.status, "垫资本金归还办理失败，请核对原回执", requestId),
    [400, 403, 404].includes(response.status) || (response.status === 409 && body?.code === "REGISTERED_PRINCIPAL_RETURN_REJECTED"),
  );
}

export async function fetchPrincipalReturns(responseIsCurrent: () => boolean) {
  return result<PrincipalReturnReadModel>(await apiFetch("/fund-accounts/principal-returns", { responseIsCurrent }));
}

export async function fetchPrincipalReturnResult(key: string, responseIsCurrent: () => boolean) {
  return result<ReturnResult>(await apiFetch(`/fund-accounts/principal-returns/results/${encodeURIComponent(key)}`, { responseIsCurrent }));
}

export async function applyPrincipalReturn(command: Extract<PrincipalReturnCommand, { kind: "apply" }>, responseIsCurrent: () => boolean) {
  return result<ReturnResult>(await apiFetch("/fund-accounts/principal-returns/applications", {
    responseIsCurrent, method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...command.input, idempotencyKey: command.idempotencyKey }),
  }));
}

export async function actOnPrincipalReturn(command: Extract<PrincipalReturnCommand, { kind: "act" }>, password: string, responseIsCurrent: () => boolean) {
  return result<ReturnResult>(await apiFetch(`/fund-accounts/principal-returns/applications/${encodeURIComponent(command.applicationId)}/actions`, {
    responseIsCurrent, method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...command.input, idempotencyKey: command.idempotencyKey, confirmationPassword: password || undefined }),
  }));
}

export async function payPrincipalReturn(command: Extract<PrincipalReturnCommand, { kind: "pay" }>, password: string, responseIsCurrent: () => boolean) {
  return result<ReturnResult>(await apiFetch(`/fund-accounts/principal-returns/applications/${encodeURIComponent(command.applicationId)}/payments`, {
    responseIsCurrent, method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...command.input, idempotencyKey: command.idempotencyKey, confirmationPassword: password || undefined }),
  }));
}

export interface ReversePrincipalReturnPaymentInput {
  expectedRevision: number;
  expectedRegistrationId?: string;
  reason: string;
  confirmationPassword: string;
  idempotencyKey: string;
}

export async function reversePrincipalReturnPayment(
  applicationId: string,
  paymentId: string,
  input: ReversePrincipalReturnPaymentInput,
  responseIsCurrent: () => boolean
) {
  return result<ReturnResult>(
    await apiFetch(
      `/fund-accounts/principal-returns/applications/${encodeURIComponent(applicationId)}/payments/${encodeURIComponent(paymentId)}/reverse`,
      {
        responseIsCurrent,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    )
  );
}
