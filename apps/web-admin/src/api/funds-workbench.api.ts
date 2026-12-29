import { apiFetch } from "./api-fetch";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";

export type FundsWorkbenchView = "all" | "pending_action" | "in_progress" | "pending_funds" | "partial_payment" | "pending_refund" | "pending_evidence" | "completed";
export type FundsWorkbenchSource = "all" | "contract_payment" | "spot_procurement_payment" | "expense_reimbursement" | "incidental_expense" | "loan_disbursement";
export type FundsWorkbenchSort =
  | "createdAt:desc"
  | "createdAt:asc"
  | "updatedAt:desc"
  | "updatedAt:asc"
  | "amount:desc"
  | "amount:asc"
  | "priority:asc";

export interface FundsWorkbenchItem {
  id: string;
  code: string;
  source: Exclude<FundsWorkbenchSource, "all">;
  project: { id: string; code: string; name: string } | null;
  sourceDocument: string;
  reason: string;
  payeeName: string | null;
  payerName: string | null;
  handlerName?: string | null;
  applicantName?: string | null;
  purchaserName?: string | null;
  summaryTags?: string[];
  materialSummary?: string | null;
  invoiceSummary?: string | null;
  requestedAmountCents: string;
  paidAmountCents: string | null;
  remainingAmountCents: string | null;
  status: string;
  statusLabel: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  pendingRefund: boolean;
  pendingEvidence: boolean;
  pendingMyAction: boolean;
  canRecordPayment?: boolean;
  createdAt?: string;
  updatedAt: string;
  paymentSubject?: string | null;
  originalDebtorCompanyId?: string | null;
  payeeIdentityKey?: string | null;
  effectivePayeeName?: string | null;
  applicantPhoneSnapshot?: string | null;
  payeeAccountNameSnapshot?: string | null;
  payeeBankNameSnapshot?: string | null;
  payeeBankAccountSnapshot?: string | null;
  paymentPlanId?: string | null;
  paymentPlanCode?: string | null;
  paymentPlanTitle?: string | null;
  plannedFundAccountLabel?: string | null;
  plannedPayerAccountNameSnapshot?: string | null;
  paymentPriority?: "urgent" | "normal" | "deferred";
  paymentPriorityNote?: string | null;
  paymentPriorityUpdatedByName?: string | null;
  paymentPriorityUpdatedAt?: string | null;
  canSetPaymentPriority?: boolean;
  paymentPriorityBusinessType?:
    | "payment_request"
    | "expense_claim"
    | "spot_procurement_payment"
    | "temporary_contract_advance"
    | "company_transfer"
    | "registered_principal_return"
    | "outbound_loan";
  voidedRemainingAmountCents?: string | null;
  closedShortReason?: string | null;
}

export interface FundsWorkbenchReadModel {
  view: FundsWorkbenchView;
  source: FundsWorkbenchSource;
  publicCashCustodySetupRequired?: boolean;
  items: FundsWorkbenchItem[];
  viewCounts: Record<FundsWorkbenchView, number>;
  sourceCounts: Record<Exclude<FundsWorkbenchSource, "all">, number>;
}

export async function fetchFundsWorkbench(query: { view?: FundsWorkbenchView; source?: FundsWorkbenchSource; sort?: FundsWorkbenchSort } = {}) {
  const parameters = new URLSearchParams();
  if (query.view && query.view !== "all") parameters.set("view", query.view);
  if (query.source && query.source !== "all") parameters.set("source", query.source);
  if (query.sort) parameters.set("sort", query.sort);
  const response = await apiFetch(`/funds-workbench${parameters.size ? `?${parameters.toString()}` : ""}`);
  if (response.ok) return response.json() as Promise<FundsWorkbenchReadModel>;
  let message = "";
  let requestId = extractResponseRequestId(response.headers);
  try {
    const body = await response.clone().json();
    requestId = extractResponseRequestId(response.headers, body);
    message = extractApiErrorMessage(body, response.status, "读取统一资金工作台失败", requestId);
  } catch {
    message = formatApiErrorMessage("", response.status, "读取统一资金工作台失败", requestId);
  }
  throw new Error(message);
}
