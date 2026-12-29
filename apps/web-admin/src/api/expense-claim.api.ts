import { apiFetch } from "./api-fetch";
import type { BusinessEntrySceneDefinition, GeneralProcurementPaymentCategory } from "@jiangkong/shared-domain";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";

export type ExpenseClaimWorkbenchView = "all" | "drafts" | "in_progress" | "pending_funds" | "completed" | "ended";
export type ExpensePaymentSubjectKind = "company" | "public_cash" | "pending";

export interface ExpenseClaimLatestRejection {
  approvalInstanceId: string;
  nodeName: string;
  actorUserId: string;
  actorName: string;
  roleKey: string | null;
  action: "reject" | "return_to_applicant" | "return_to_previous";
  comment: string | null;
  actedAt: string;
  canResubmit: boolean;
}

export interface ExpenseClaimListItemReadModel {
  id: string;
  code: string;
  claimType: "reimbursement" | "loan" | "incidental_expense";
  incidentalExpenseCategory:
    | "temporary_service"
    | "temporary_machinery_shift"
    | "sporadic_labor"
    | "other_incidental"
    | GeneralProcurementPaymentCategory
    | null;
  status: string;
  loanFundingChannel?: "public_cash" | "company" | null;
  projectId: string | null;
  project: { id: string; code: string; name: string } | null;
  companyEntityNameSnapshot: string | null;
  paymentSubject?: ExpensePaymentSubjectKind | null;
  paymentSubjectNameSnapshot?: string | null;
  applicantUserId?: string | null;
  applicantNameSnapshot: string;
  handledByNameSnapshot: string;
  reason: string;
  requestedAmountCents: string;
  requestedAmountYuan?: string | null;
  loanOffsetAmountCents: string;
  companyPayableAmountCents: string;
  fundedAmountCents: string;
  voidedRemainingAmountCents?: string;
  closedShortAt?: string | null;
  refundedAmountCents?: string;
  createdAt?: string;
  submittedAt?: string | null;
  updatedAt: string;
  latestRejection?: ExpenseClaimLatestRejection | null;
  currentNodeName?: string;
  pendingApproverNames?: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  returnReason?: string;
}

export interface LinkedProcurementAttachmentReadModel {
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: string;
  category: string;
}

export interface LinkedProcurementSummaryReadModel {
  linkId: string;
  procurementId: string;
  procurementKind: "general" | "spot_material";
  sortOrder: number;
  code: string;
  scope: string;
  projectId: string | null;
  companyEntityId: string | null;
  companyName: string | null;
  category: string | null;
  categoryLabel: string | null;
  reason: string;
  estimatedAmount: string | null;
  applicantUserId: string;
  applicantName: string;
  handlerUserId: string | null;
  handlerName: string | null;
  status: string;
  requestProtocolVersion: number;
  attachments: LinkedProcurementAttachmentReadModel[];
}

export interface ExpenseClaimDetailReadModel extends Omit<ExpenseClaimListItemReadModel, "handledByNameSnapshot"> {
  costBearingCompanySpecified?: boolean;
  costBearingCompanyEntityId?: string | null;
  costBearingCompanyName?: string | null;
  bearingCompanyOptions?: ExpenseBearingCompanyOption[];
  generalProcurementId?: string | null;
  spotProcurementId?: string | null;
  linkedProcurementKind?: "general" | "spot_material" | null;
  linkedProcurementCount?: number;
  linkedProcurements?: LinkedProcurementSummaryReadModel[];
  cashCostAllocationOptions?: Array<{ costImpactId: string; lineNumber?: string; description: string | null; availableAmountCents: string }>;
  canDeleteDraft?: boolean;
  canAbandonReturnedDraft?: boolean;
  abandonedAt?: string | null;
  approvalInstanceId?: string | null;
  canWithdrawApproval?: boolean;
  canEditReturnedDraft?: boolean;
  returnedDraftEntryDefinition?: BusinessEntrySceneDefinition | null;
  generalProcurement?: { id: string; code: string; scope?: string; reason?: string } | null;
  spotProcurement?: { id: string; code: string; projectId?: string } | null;
  entrySnapshots: ExpenseClaimEntrySnapshotReadModel[];
  applicantPhoneSnapshot: string | null;
  handledByNameSnapshot: string;
  proxyReason: string | null;
  factWitnessUserId?: string | null;
  factWitnessNameSnapshot: string | null;
  allowGeneralLoanOffset?: boolean;
  closeProcurementOnApprove?: boolean;
  paymentMethod: string | null;
  payeeNameSnapshot: string | null;
  payeeAccountNameSnapshot: string | null;
  payeeBankNameSnapshot: string | null;
  payeeBankAccountSnapshot: string | null;
  originalDebtorCompanyId?: string | null;
  paymentSubject?: ExpensePaymentSubjectKind | null;
  paymentSubjectCompanyEntityId: string | null;
  paymentSubjectNameSnapshot: string | null;
  paymentSubjectAdjustmentReason: string | null;
  paymentSubjectAdjustedAt: string | null;
  paymentSubjectAdjustedByUserId: string | null;
  paymentSubjectAdjustedByRoleKey: string | null;
  loanFundingChannel?: "public_cash" | "company" | null;
  loanFundingChannelAdjustmentReason?: string | null;
  loanFundingChannelAdjustedAt?: string | null;
  loanFundingChannelAdjustedByUserId?: string | null;
  loanFundingChannelAdjustedByRoleKey?: string | null;
  loanFundingChannelAdjustedByName?: string | null;
  loanExpectedClearanceAt: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  lines: Array<{ id: string; sortOrder: number; expenseCategory: string; occurredOn: string; purpose: string; quantity: string | null; receiptCount: number; amountCents: string; amountYuan?: string | null; evidenceType: string; noEvidenceReason: string | null; remark: string | null }>;
  sourcePurchase: ExpenseClaimSourcePurchase | null;
  attachments: Array<{
    id: string;
    fileId: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    fileStatus: string;
    category: "invoice" | "receipt_or_other" | "other";
    expenseCategory: string | null;
    stage: "draft" | "approval_frozen" | "post_submit_append";
    attachedByUserId: string;
    attachedByName: string;
    frozenAt: string | null;
    removedAt: string | null;
    createdAt: string;
  }>;
  attachmentPermissions: { canAppendEvidence: boolean };
  paymentSubjectPermissions: { canAdjust: boolean };
  paymentSubjectCompanyEntities: Array<{ id: string; name: string }>;
  fundsPermissions: {
    canRecordPayment: boolean;
    canRecordPublicCashPayment?: boolean;
    canVoidRemaining?: boolean;
    needsPublicCashCustodianSetup?: boolean;
    canRecordReimbursementPayment: boolean;
    canGenerateFinalPaymentPdf: boolean;
    canGenerateLoanFinalDisbursementPdf: boolean;
    canAdjustLoanFundingChannel?: boolean;
    canRecordLoanDisbursement: boolean;
    canRecordLoanPublicCashDisbursement?: boolean;
    canRecordLoanRepayment: boolean;
    canRecordLoanPublicCashRepayment?: boolean;
    canConfirmLoanRepayment: boolean;
    canReverseLoanRepayment: boolean;
    canReversePaymentExecution?: boolean;
  };
  paymentCapacity?: {
    payableCents: string;
    fundedAmountCents: string;
    refundedCents: string;
    netPaidCents: string;
    remainingPayableCents: string;
    overpaidCents: string;
    status: string;
    costConfirmed: boolean;
  };
  paymentRefunds?: Array<{
    id: string;
    expenseClaimPaymentExecutionId?: string | null;
    amountCents: string;
    receivedAt?: string;
    reason?: string | null;
  }>;
  paymentExecutions: Array<{
    id: string;
    amountCents: string;
    paidAt: string;
    paymentMethod: string;
    voucherFileId: string | null;
    paymentBatchId?: string | null;
    effectiveVoucherFileId?: string | null;
    recordedByUserId: string;
    note: string | null;
    createdAt: string;
    status?: "confirmed" | "reversed";
    reversedAt?: string | null;
    reversalReason?: string | null;
    canReverse?: boolean;
    reverseBlockedReason?: string | null;
    currentAccountRegistrationId?: string | null;
    paymentBatch?: {
      id: string;
      code: string;
      voucherFileId: string | null;
      paymentChannel: "public_cash" | "company_account";
      totalAmountCents: string | null;
      claimCount: number;
      paidAt: string;
      siblingClaims: Array<{
        id: string;
        code: string;
        projectId: string | null;
        amountCents: string;
      }>;
    };
    registeredFunding?: {
      actualPayerCompanyId: string | null;
      actualPayerKind?: "public_cash";
      actualPayerName: string;
      originalDebtorCompanyId: string | null;
      openingTreatment?: OperationalOpeningTreatment;
      openingReason?: string | null;
      openingEvidence?: string | null;
      relationshipEntryId: string | null;
    };
  }>;
  loanAccount: { id: string; fundedAmountCents: string; offsetAmountCents: string; repaidAmountCents: string; reservedOffsetAmountCents: string; balanceAmountCents: string; availableToRepayCents?: string } | null;
  voidedRemainingAmountCents?: string;
  closedShortAt?: string | null;
  closedShortReason?: string | null;
  loanDisbursements: Array<{ id: string; amountCents: string; occurredAt: string; paymentMethod: string | null; voucherFileId: string | null; fundingChannel?: string | null; fundAccountId?: string | null; fundAccountName?: string | null; note: string | null }>;
  loanRepayments: Array<{ id: string; amountCents: string; repaidAt: string; paymentMethod: string; voucherFileId: string | null; status: string; fundingChannel?: string | null; fundAccountId?: string | null; fundAccountName?: string | null; recordedByName?: string | null; confirmedByName?: string | null; reversedByName?: string | null; reversedAt?: string | null; confirmationNote: string | null; reversalReason: string | null; createdAt: string }>;
  finalPaymentPdf: { id: string; fileId: string; createdAt: string } | null;
  approval: {
    currentNodeName: string;
    canReview: boolean;
    requiresSelfReviewConfirmation: boolean;
    reviewBlockedReason?: string;
    approvalInstanceId?: string;
    actionableDuties?: Array<{ index: number; name: string }>;
  } | null;
  latestRejection?: ExpenseClaimLatestRejection | null;
}

export interface ExpenseClaimSourcePurchase {
  batchId: string;
  kind: "spot_material" | "general";
  supplierName: string;
  status: string;
  totalAmountCents: string;
  effectiveTotalAmountCents: string;
  costConfirmed: boolean;
  costConfirmedAt: string | null;
  procurementId: string;
  procurementCode: string | null;
  categoryLabel: string | null;
  projectId: string | null;
  companyEntityId: string | null;
  attachments: Array<{
    fileId: string;
    category: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    fileStatus: string;
  }>;
}

export interface ExpenseCategoryOption {
  name: string;
  isDefault: boolean;
  usageCount: number;
}

export interface ExpenseClaimEntrySnapshotReadModel {
  id: string;
  frozenAt: string;
  definitionSnapshot: BusinessEntrySceneDefinition;
  valuesSnapshot: Record<string, unknown>;
}

export interface ExpenseBearingCompanyOption {
  projectId: string;
  companyEntityId: string;
  companyNameSnapshot: string;
}

export interface ExternalLoanBorrowerScopeBalance {
  scopeKey: string;
  projectId: string | null;
  companyEntityId: string | null;
  balanceAmountCents: string;
  reservedOffsetAmountCents: string;
  availableOffsetAmountCents: string;
}

export interface ExternalLoanBorrowerOption {
  borrowerKey: string;
  name: string;
  phone: string | null;
  totalBalanceAmountCents: string;
  scopes: ExternalLoanBorrowerScopeBalance[];
}

export interface SelfLoanBalanceScope {
  scopeKey: string;
  projectId: string | null;
  companyEntityId: string | null;
  balanceAmountCents: string;
  reservedOffsetAmountCents: string;
  availableOffsetAmountCents: string;
}

export interface SelfLoanBalancesSummary {
  totalAvailableOffsetAmountCents: string;
  general: SelfLoanBalanceScope | null;
  projects: Array<SelfLoanBalanceScope & { projectId: string }>;
}

export interface ExpenseClaimCreateOptions {
  entryDefinition: BusinessEntrySceneDefinition;
  reimbursementEntryDefinition?: BusinessEntrySceneDefinition;
  companyEntities: Array<{ id: string; name: string }>;
  projects: Array<{ id: string; code: string; name: string }>;
  selfProjectIds: string[];
  bearingCompanyOptions?: ExpenseBearingCompanyOption[];
  selfApplicantUserId: string;
  canProxy: boolean;
  canProxyProcurementReimbursement?: boolean;
  applicantUsers: Array<{ id: string; name: string }>;
  externalLoanBorrowers?: ExternalLoanBorrowerOption[];
  selfLoanBalances?: SelfLoanBalancesSummary;
  factWitnessUsers: Array<{ id: string; name: string }>;
  expenseCategories: ExpenseCategoryOption[];
  availableActions: string[];
  incidentalExpenseCategories: Array<{
    key:
      | "temporary_service"
      | "temporary_machinery_shift"
      | "sporadic_labor"
      | "other_incidental"
    | GeneralProcurementPaymentCategory;
    label: string;
  }>;
}

export interface ExpenseClaimActionCapabilityReadModel {
  claimId: string;
  availableActions: string[];
  removableAttachmentIds: string[];
}

export type ExpenseClaimAttachmentCategory = "invoice" | "receipt_or_other" | "other";

export interface CreateExpenseClaimAttachmentInput {
  fileId: string;
  category?: ExpenseClaimAttachmentCategory;
  expenseCategory?: string;
  note?: string;
}

export interface UploadedExpenseClaimPreCreateAttachment {
  id: string;
  originalName?: string;
  mimeType?: string;
  sizeBytes?: number;
}

export type CreateExpenseClaimPayload = {
  generalProcurementId?: string;
  spotProcurementId?: string;
  generalProcurementIds?: string[];
  spotProcurementIds?: string[];
  generalProcurementRequestKey?: string;
  claimType: "reimbursement" | "loan" | "incidental_expense";
  incidentalExpenseCategory?:
    | "temporary_service"
    | "temporary_machinery_shift"
    | "sporadic_labor"
    | "other_incidental"
    | GeneralProcurementPaymentCategory;
  paymentSubjectKind?: ExpensePaymentSubjectKind;
  companyEntityId?: string | null;
  loanFundingChannel?: "public_cash" | "company";
  costBearingCompanyEntityId?: string | null;
  projectId?: string;
  factWitnessUserId?: string;
  applicantUserId?: string;
  applicantName?: string;
  applicantPhone?: string;
  reason: string;
  paymentMethod?: string;
  payeeName?: string;
  payeeAccountName?: string;
  payeeBankName?: string;
  payeeBankAccount?: string;
  loanExpectedClearanceOn?: string;
  allowGeneralLoanOffset?: boolean;
  closeProcurementOnApprove?: boolean;
  attachments?: CreateExpenseClaimAttachmentInput[];
  lines?: Array<{
    expenseCategory: string;
    occurredOn: string;
    purpose: string;
    quantity?: string;
    receiptCount: number;
    evidenceType: "invoice" | "receipt_or_other" | "none";
    noEvidenceReason?: string;
    remark?: string;
  } & (
    | { amountCents: string; amountYuan?: never }
    | { amountCents?: never; amountYuan: string }
  )>;
} & (
  | { requestedAmountCents: string; requestedAmountYuan?: never }
  | { requestedAmountCents?: never; requestedAmountYuan: string }
);

export interface CreatedExpenseClaim {
  id: string;
  code: string;
  status: string;
  requestedAmountCents: string;
  requestedAmountYuan?: string | null;
}

async function ensureOk(response: Response): Promise<void> {
  if (response.ok) return;
  let message = "";
  let requestId = extractResponseRequestId(response.headers?.get("x-request-id"));
  try {
    const data = await response.clone().json();
    requestId = extractResponseRequestId(response.headers?.get("x-request-id"), data);
    message = extractApiErrorMessage(
      data,
      response.status,
      "读取费用与报销工作台失败",
      requestId
    );
  } catch {
    message = formatApiErrorMessage(
      "",
      response.status,
      "读取费用与报销工作台失败",
      requestId
    );
  }
  throw Object.assign(new Error(message), { status: response.status, requestId });
}

export interface ExpenseClaimLedgerColumn {
  key: string;
  header: string;
  required: boolean;
}

export interface ExpenseClaimLedgerRow {
  id: string;
  code: string;
  claimType: string;
  claimTypeLabel: string;
  categoryLabel: string;
  loanFundingChannel?: "public_cash" | "company" | null;
  status: string;
  statusLabel: string;
  projectId: string | null;
  projectName: string;
  companyName: string;
  applicantUserId?: string | null;
  applicantName: string;
  handledByName: string;
  reason: string;
  payeeName: string;
  requestedAmountCents: string;
  requestedAmountYuan?: string | null;
  loanOffsetAmountCents: string;
  companyPayableAmountCents: string;
  fundedAmountCents: string;
  voidedRemainingAmountCents?: string;
  closedShortAt?: string | null;
  refundedAmountCents?: string;
  createdAt?: string;
  submittedAt?: string | null;
  updatedAt: string;
  latestRejection?: ExpenseClaimLatestRejection | null;
  currentNodeName?: string;
  pendingApproverNames?: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  returnReason?: string;
}

export interface ExpenseClaimLedgerQuery {
  view?: ExpenseClaimWorkbenchView;
  claimType?: "reimbursement" | "incidental_expense" | "loan";
  page?: number;
  pageSize?: number;
  projectId?: string;
  dateFrom?: string;
  dateTo?: string;
  status?: string;
  keyword?: string;
  sort?: string;
  columns?: string;
}

export interface ExpenseClaimLedgerPage {
  rows: ExpenseClaimLedgerRow[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  summary: {
    total: number;
    drafts: number;
    inProgress: number;
    pendingFunds: number;
    completed?: number;
    ended?: number;
    knownAmountRows: number;
  };
  filters: Record<string, string | null>;
  columns: ExpenseClaimLedgerColumn[];
}

export async function fetchExpenseClaimLedger(query: ExpenseClaimLedgerQuery = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    const text = String(value).trim();
    if (text === "") continue;
    params.set(key, text);
  }
  const suffix = params.size ? `?${params.toString()}` : "";
  const response = await apiFetch(`/expense-claims/ledger${suffix}`);
  await ensureOk(response);
  return response.json() as Promise<ExpenseClaimLedgerPage>;
}

export async function downloadExpenseClaimLedger(query: ExpenseClaimLedgerQuery = {}) {
  const params = new URLSearchParams();
  const entries: Array<[string, string | number | undefined]> = [];
  // 只上送业务筛选，未知字段不进入导出请求。
  if (typeof query === "object" && query !== null) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      const text = String(value).trim();
      if (text === "") continue;
      entries.push([key, text]);
    }
  }
  for (const [key, value] of entries) params.set(key, String(value));
  const search = params.toString();
  const response = await apiFetch(
    `/expense-claims/ledger-export${search ? `?${search}` : ""}`
  );
  if (!response.ok) {
    const errorBody = await response.json().catch(() => null);
    const requestId = extractResponseRequestId(response.headers, errorBody);
    throw new Error(
      extractApiErrorMessage(errorBody, response.status, "导出费用与报销台账失败", requestId)
    );
  }
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/u.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : "费用与报销台账.xlsx";
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function fetchExpenseClaimExpenseCategories(companyEntityId?: string | null) {
  const query = new URLSearchParams();
  if (companyEntityId) query.set("companyEntityId", companyEntityId);
  const suffix = query.size ? `?${query.toString()}` : "";
  const response = await apiFetch(`/expense-claims/expense-categories${suffix}`);
  await ensureOk(response);
  return response.json() as Promise<{ categories: ExpenseCategoryOption[] }>;
}

export async function fetchExpenseClaimCreateOptions() {
  const response = await apiFetch("/expense-claims/create-options");
  await ensureOk(response);
  return response.json() as Promise<ExpenseClaimCreateOptions>;
}

export interface SelectableAdvanceProcurement {
  kind: "general" | "spot_material";
  id: string;
  code: string;
  scope: "project" | "company_daily";
  projectId: string | null;
  projectName: string;
  category: string;
  categoryLabel: string;
  reason: string;
  estimatedAmount: string | null;
  applicantName: string;
  updatedAt: string;
}

export async function fetchExpenseClaimSelectableProcurements(
  params: { projectId?: string; excludeClaimId?: string; kind?: string; scope?: string } = {}
) {
  const query = new URLSearchParams();
  if (params.projectId) query.set("projectId", params.projectId);
  if (params.excludeClaimId) query.set("excludeClaimId", params.excludeClaimId);
  if (params.kind) query.set("kind", params.kind);
  if (params.scope) query.set("scope", params.scope);
  const suffix = query.toString() ? `?${query.toString()}` : "";
  const response = await apiFetch(`/expense-claims/selectable-procurements${suffix}`);
  await ensureOk(response);
  return response.json() as Promise<{ items: SelectableAdvanceProcurement[] }>;
}

export async function createExpenseClaim(payload: CreateExpenseClaimPayload) {
  const response = await apiFetch("/expense-claims", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  await ensureOk(response);
  return response.json() as Promise<CreatedExpenseClaim>;
}

export async function submitExpenseClaim(claimId: string) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/submission`, { method: "POST" });
  await ensureOk(response);
  return response.json() as Promise<{ id: string; status: string; submittedAt: string; approvalInstanceId?: string }>;
}

export interface EditReturnedExpenseClaimDraftInput {
  expectedUpdatedAt: string;
  reason: string;
  claimType?: "reimbursement" | "loan" | "incidental_expense";
  projectId?: string | null;
  applicantUserId?: string | null;
  applicantName?: string | null;
  applicantPhone?: string | null;
  factWitnessUserId?: string | null;
  allowGeneralLoanOffset?: boolean;
  closeProcurementOnApprove?: boolean;
  paymentSubjectKind?: ExpensePaymentSubjectKind;
  companyEntityId?: string | null;
  costBearingCompanyEntityId?: string | null;
  lines?: CreateExpenseClaimPayload["lines"];
  requestedAmountCents?: string;
  requestedAmountYuan?: string;
  loanFundingChannel?: "public_cash" | "company" | null;
  loanExpectedClearanceOn?: string | null;
  incidentalExpenseCategory?: string | null;
  generalProcurementId?: string | null;
  spotProcurementId?: string | null;
  generalProcurementIds?: string[];
  spotProcurementIds?: string[];
  paymentMethod?: string | null;
  payeeName?: string | null;
  payeeAccountName?: string | null;
  payeeBankName?: string | null;
  payeeBankAccount?: string | null;
}

export async function withdrawExpenseClaim(claimId: string, approvalInstanceId: string, reason?: string) {
  const trimmedReason = reason?.trim();
  const payload: { approvalInstanceId: string; reason?: string } = {
    approvalInstanceId,
    ...(trimmedReason ? { reason: trimmedReason } : {})
  };
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/withdrawal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  await ensureOk(response);
  return response.json() as Promise<{ id: string; status: string }>;
}

export async function editReturnedExpenseClaimDraft(claimId: string, body: EditReturnedExpenseClaimDraftInput) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/draft`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<{
    id: string;
    code?: string;
    claimType?: string;
    status: string;
    updatedAt: string;
    requestedAmountCents: string;
    requestedAmountYuan?: string;
    numericProtocolVersion?: number;
  }>;
}

export async function reviewExpenseClaim(claimId: string, body: {
  decision: "approve" | "reject" | "return_to_previous";
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
  approvalInstanceId?: string;
  approvalDutyIndex?: number;
}) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/approval`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<{ id: string; status: string; completed?: boolean }>;
}

export async function attachExpenseClaimAttachment(
  claimId: string,
  body: { fileId: string; category: "invoice" | "receipt_or_other" | "other"; expenseCategory?: string }
) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/attachments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<{ id: string }>;
}

export async function appendExpenseClaimAttachment(
  claimId: string,
  body: { fileId: string; category: "invoice" | "receipt_or_other" | "other"; expenseCategory?: string }
) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/attachments/append`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<{ id: string }>;
}

export async function removeExpenseClaimAttachment(claimId: string, attachmentId: string, reason?: string) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/attachments/${encodeURIComponent(attachmentId)}/removal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(reason ? { reason } : {})
  });
  await ensureOk(response);
  return response.json() as Promise<{ id: string }>;
}

export async function fetchExpenseClaimDetail(claimId: string) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}`);
  await ensureOk(response);
  return response.json() as Promise<ExpenseClaimDetailReadModel>;
}

export async function fetchExpenseClaimActionCapability(claimId: string, funding?: { scopeKey?: string }) {
  const scopeQuery = funding?.scopeKey === "public_cash" ? "?scopeKey=public_cash" : "";
  const response = await apiFetch(
    `/expense-claims/${encodeURIComponent(claimId)}/capability${scopeQuery}`
  );
  await ensureOk(response);
  return response.json() as Promise<ExpenseClaimActionCapabilityReadModel>;
}

async function uploadExpenseClaimPrivateFile(
  path: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  const form = new FormData();
  form.append("file", file, fileName);
  if (idempotencyKey !== undefined) {
    form.append("idempotencyKey", idempotencyKey);
  }
  const response = await apiFetch(path, { method: "POST", body: form });
  await ensureOk(response);
  return response.json() as Promise<{ id: string }>;
}

export async function uploadExpenseClaimPreCreateDraftAttachmentFile(
  file: Blob,
  fileName: string,
  idempotencyKey?: string
): Promise<UploadedExpenseClaimPreCreateAttachment> {
  const form = new FormData();
  form.append("file", file, fileName);
  if (idempotencyKey !== undefined) {
    form.append("idempotencyKey", idempotencyKey);
  }
  const response = await apiFetch("/expense-claims/draft-attachment-file-uploads", {
    method: "POST",
    body: form
  });
  await ensureOk(response);
  return response.json() as Promise<UploadedExpenseClaimPreCreateAttachment>;
}

export function uploadExpenseClaimDraftAttachmentFile(
  claimId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return uploadExpenseClaimPrivateFile(
    `/expense-claims/${encodeURIComponent(claimId)}/draft-attachment-file-uploads`,
    file,
    fileName,
    idempotencyKey
  );
}

export function uploadExpenseClaimAppendAttachmentFile(
  claimId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return uploadExpenseClaimPrivateFile(
    `/expense-claims/${encodeURIComponent(claimId)}/append-attachment-file-uploads`,
    file,
    fileName,
    idempotencyKey
  );
}

export function uploadExpenseClaimPaymentVoucherFile(
  claimId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string,
  scopeKey?: string
) {
  const query = scopeKey === "public_cash" ? "?scopeKey=public_cash" : "";
  return uploadExpenseClaimPrivateFile(
    `/expense-claims/${encodeURIComponent(claimId)}/payment-voucher-file-uploads${query}`,
    file,
    fileName,
    idempotencyKey
  );
}

export async function adjustExpenseClaimPaymentSubject(claimId: string, body: {
  paymentSubjectKind?: ExpensePaymentSubjectKind;
  companyEntityId?: string | null;
  costBearingScope?: "keep" | "project";
  reason: string;
}) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/payment-subject`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<{
    id: string;
    paymentSubject?: ExpensePaymentSubjectKind;
    paymentSubjectCompanyEntityId: string | null;
    paymentSubjectNameSnapshot: string;
    costBearingCompanySpecified?: boolean;
    costBearingCompanyEntityId?: string | null;
    paymentSubjectAdjustmentReason: string;
    paymentSubjectAdjustedAt: string;
    paymentSubjectAdjustedByUserId: string;
    paymentSubjectAdjustedByRoleKey: string;
  }>;
}

export type OperationalOpeningTreatment = "not_included" | "included_in_opening";

export interface ExpenseRegisteredFundingInput {
  scopeKey: string;
  expectedRegistrationId: string;
  openingTreatment?: OperationalOpeningTreatment;
  openingReason?: string;
  openingEvidence?: string;
  sourceAllocations?: Array<{ sourceBatchId: string; amountCents: string }>;
  autoAllocateSources?: boolean;
  costAllocations?: Array<{ costImpactId: string; amountCents: string }>;
}
export interface ExpenseClaimPaymentInput {
  amountCents: string;
  paidAt: string;
  paymentMethod: string;
  voucherFileId: string;
  confirmationPassword: string;
  directorProxyReason?: string;
  bankFeeCents?: string;
  note?: string;
  registeredFunding?: ExpenseRegisteredFundingInput;
  voidRemainingAfterPayment?: boolean;
  voidRemainingReason?: string;
}

export async function recordExpenseClaimPayment(claimId: string, body: ExpenseClaimPaymentInput) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/payments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<{ id: string; expenseClaimId: string; paidAmountCents: string; status: string;
    registeredFunding?: { actualPayerCompanyId: string | null; actualPayerKind?: "public_cash"; relationshipEntryId: string | null };
  }>;
}

export async function generateExpenseClaimFinalPaymentPdf(claimId: string) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/final-payment-pdf`, { method: "POST" });
  await ensureOk(response);
  return response.json() as Promise<{ pdfDocumentId: string; fileId: string; existed: boolean }>;
}

export async function voidExpenseClaimRemaining(
  claimId: string,
  body: { reason: string; confirmationPassword: string }
) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/void-remaining`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<{
    id: string;
    code: string;
    status: string;
    paidAmountCents: string;
    voidedRemainingAmountCents: string;
    closedShortAt: string;
    closedShortReason: string;
  }>;
}

export async function deleteExpenseClaimDraft(claimId: string, expectedUpdatedAt: string) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  if (capability.claimId !== claimId || !capability.availableActions.includes("delete_expense_claim_draft")) throw new Error("当前费用草稿不能删除，请刷新后核对");
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/draft-deletion`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedUpdatedAt })
  });
  await ensureOk(response);
  return response.json() as Promise<{ id: string; deleted: boolean }>;
}

export async function abandonExpenseClaim(
  claimId: string,
  body: { expectedUpdatedAt: string; reason: string }
) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  if (capability.claimId !== claimId || !capability.availableActions.includes("abandon_expense_claim")) {
    throw new Error("当前费用申请不可放弃，请刷新后核对");
  }
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/abandonment`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<{ id: string; status: string; voidedAt: string; alreadyEnded?: boolean }>;
}

export async function adjustExpenseClaimLoanFundingChannel(
  claimId: string,
  body: { fundingChannel: "public_cash" | "company"; reason: string }
) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/loan-funding-channel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<{
    id: string;
    loanFundingChannel: "public_cash" | "company";
    loanFundingChannelAdjustmentReason: string;
    loanFundingChannelAdjustedAt: string;
    loanFundingChannelAdjustedByUserId: string;
    loanFundingChannelAdjustedByRoleKey: string;
  }>;
}

export function uploadExpenseClaimDisbursementVoucherFile(
  claimId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string,
  scopeKey?: string
) {
  const query = scopeKey === "public_cash" ? "?scopeKey=public_cash" : "";
  return uploadExpenseClaimPrivateFile(
    `/expense-claims/${encodeURIComponent(claimId)}/disbursement-voucher-file-uploads${query}`,
    file,
    fileName,
    idempotencyKey
  );
}

export interface LoanDisbursementInput {
  amountCents: string;
  paidAt: string;
  paymentMethod: string;
  voucherFileId: string;
  confirmationPassword: string;
  directorProxyReason?: string;
  bankFeeCents?: string;
  note?: string;
  voidRemainingAfterPayment?: boolean;
  voidRemainingReason?: string;
  registeredFunding: {
    scopeKey: string;
    expectedRegistrationId: string;
    openingTreatment?: OperationalOpeningTreatment;
    openingReason?: string;
    openingEvidence?: string;
    sourceAllocations?: Array<{ sourceBatchId: string; amountCents: string }>;
    autoAllocateSources?: boolean;
  };
}

export async function recordExpenseClaimLoanDisbursement(claimId: string, body: LoanDisbursementInput) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/disbursements`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<{
    id: string;
    expenseClaimId: string;
    loanAccountId: string;
    amountCents: string;
    fundedAmountCents: string;
    fundAccountName: string;
    fundingChannel: "public_cash" | "company";
    status: string;
  }>;
}

export async function generateExpenseClaimLoanFinalDisbursementPdf(claimId: string) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/final-disbursement-pdf`, {
    method: "POST"
  });
  await ensureOk(response);
  return response.json() as Promise<{ pdfDocumentId: string; fileId: string; existed: boolean }>;
}

export function uploadExpenseClaimRepaymentVoucherFile(
  claimId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string,
  scopeKey?: string
) {
  const query = scopeKey === "public_cash" ? "?scopeKey=public_cash" : "";
  return uploadExpenseClaimPrivateFile(
    `/expense-claims/${encodeURIComponent(claimId)}/repayment-voucher-file-uploads${query}`,
    file,
    fileName,
    idempotencyKey
  );
}

export interface EmployeeLoanRepaymentInput {
  amountCents: string;
  repaidAt: string;
  paymentMethod: string;
  voucherFileId: string;
  accountScopeKey: string;
  expectedRegistrationId: string;
  confirmationPassword: string;
  note?: string;
}

export async function recordExpenseClaimLoanRepayment(claimId: string, body: EmployeeLoanRepaymentInput) {
  const response = await apiFetch(`/expense-claims/${encodeURIComponent(claimId)}/repayments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<{
    id: string;
    loanAccountId: string;
    loanEntryId: string;
    amountCents: string;
    balanceAmountCents: string;
    fundingChannel: "public_cash" | "company";
    fundAccountName: string;
    status: string;
  }>;
}

export async function fetchExpenseClaimRepaymentActionCapability(claimId: string, repaymentId: string) {
  const response = await apiFetch(
    `/expense-claims/${encodeURIComponent(claimId)}/repayments/${encodeURIComponent(repaymentId)}/capability`
  );
  await ensureOk(response);
  return response.json() as Promise<{ claimId: string; repaymentId: string; availableActions: string[] }>;
}

export async function reverseExpenseClaimLoanRepayment(
  claimId: string,
  repaymentId: string,
  body: { reason: string; confirmationPassword: string }
) {
  const response = await apiFetch(
    `/expense-claims/${encodeURIComponent(claimId)}/repayments/${encodeURIComponent(repaymentId)}/reversal`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  await ensureOk(response);
  return response.json() as Promise<{
    id: string;
    reversalEntryId: string;
    status: string;
    balanceAmountCents: string;
  }>;
}

export async function reverseExpenseClaimPaymentExecution(
  claimId: string,
  executionId: string,
  body: {
    reason: string;
    confirmationPassword: string;
    expectedRegistrationId?: string;
    idempotencyKey?: string;
  }
) {
  const response = await apiFetch(
    `/expense-claims/${encodeURIComponent(claimId)}/payment-executions/${encodeURIComponent(executionId)}/reverse`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  await ensureOk(response);
  return response.json() as Promise<{
    executionId: string;
    expenseClaimId: string;
    paidAmountCents: string;
    status: string;
    reversalRegistrationId: string | null;
    replayed: boolean;
  }>;
}

export interface PreviewExpenseClaimPaymentBatchInput {
  claimIds: string[];
  scopeKey?: string;
  expectedRegistrationId?: string;
  idempotencyKey?: string;
}

export interface ExpenseClaimPaymentBatchPreviewClaim {
  id: string;
  code: string;
  projectId: string | null;
  project: { id: string; code: string; name: string } | null;
  reason: string;
  companyEntityId: string | null;
  companyEntityNameSnapshot: string | null;
  originalDebtorCompanyId: string | null;
  applicantUserId: string | null;
  applicantNameSnapshot: string;
  applicantPhoneSnapshot: string | null;
  payeeNameSnapshot: string | null;
  payeeAccountNameSnapshot: string | null;
  payeeBankNameSnapshot: string | null;
  payeeBankAccountSnapshot: string | null;
  requestedAmountCents: string;
  loanOffsetAmountCents: string;
  companyPayableAmountCents: string;
  fundedAmountCents: string;
  refundedCents: string;
  remainingPayableCents: string;
  status: string;
  cashCostAllocationOptions: Array<{
    costImpactId: string;
    lineNumber?: string;
    description: string;
    availableAmountCents: string;
  }>;
}

export interface ExpenseClaimPaymentBatchPreviewResult {
  alreadyRecorded?: boolean;
  recordedBatch?: {
    id: string;
    code: string;
    paidAt: string;
    totalAmountCents: string;
    claimCount: number;
    scopeKey: string;
    accountId: string;
    executions: Array<{
      id: string;
      expenseClaimId: string;
      amountCents: string;
    }>;
  };
  claimCount: number;
  totalAmountCents: string;
  payeeCompatibility: {
    payeeIdentityKey: string;
    effectivePayeeName: string;
    matchedAccountName: string | null;
    matchedBankName: string | null;
    matchedBankAccount: string | null;
    missingBankAccountCount: number;
  };
  claims: ExpenseClaimPaymentBatchPreviewClaim[];
}

export async function previewExpenseClaimPaymentBatch(
  body: PreviewExpenseClaimPaymentBatchInput
) {
  const response = await apiFetch("/expense-claims/payment-batches/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<ExpenseClaimPaymentBatchPreviewResult>;
}

export function uploadExpenseClaimPaymentBatchVoucherFile(
  file: Blob,
  fileName: string,
  idempotencyKey?: string,
  scopeKey?: string
) {
  const form = new FormData();
  form.append("file", file, fileName);
  if (idempotencyKey !== undefined) {
    form.append("idempotencyKey", idempotencyKey);
  }
  if (scopeKey !== undefined) {
    form.append("scopeKey", scopeKey);
  }
  const query = scopeKey === "public_cash" ? "?scopeKey=public_cash" : "";
  return apiFetch(`/expense-claims/payment-batches/voucher-file-uploads${query}`, {
    method: "POST",
    body: form
  }).then(async (response) => {
    await ensureOk(response);
    return response.json() as Promise<{ id: string }>;
  });
}

export interface RecordExpenseClaimPaymentBatchItemInput {
  expenseClaimId: string;
  amountCents: string;
  expectedRemainingCents?: string;
  sourceAllocations?: Array<{ sourceBatchId: string; amountCents: string }>;
  autoAllocateSources?: boolean;
  costAllocations?: Array<{ costImpactId: string; amountCents: string }>;
}

export interface RecordExpenseClaimPaymentBatchInput {
  idempotencyKey: string;
  paidAt: string;
  paymentMethod: string;
  voucherFileId: string;
  confirmationPassword: string;
  directorProxyReason?: string;
  bankFeeCents?: string;
  note?: string;
  registeredFunding: {
    scopeKey: string;
    expectedRegistrationId: string;
    openingTreatment?: OperationalOpeningTreatment;
    openingReason?: string;
    openingEvidence?: string;
    autoAllocateSources?: boolean;
  };
  items: RecordExpenseClaimPaymentBatchItemInput[];
}

export interface RecordExpenseClaimPaymentBatchResult {
  id: string;
  code: string;
  totalAmountCents: string;
  claimCount: number;
  voucherFileId: string;
  scopeKey: string;
  actualPayerCompanyId: string | null;
  actualPayerName: string;
  payeeIdentityKey: string;
  payeeDisplayName: string;
  paidAt: string;
  replayed: boolean;
  executions: Array<{
    id: string;
    expenseClaimId: string;
    amountCents: string;
    registeredFunding?: {
      actualPayerCompanyId: string | null;
      actualPayerKind?: "public_cash";
      actualPayerName: string;
      originalDebtorCompanyId: string | null;
      relationshipEntryId: string | null;
    };
  }>;
}

export async function recordExpenseClaimPaymentBatch(
  body: RecordExpenseClaimPaymentBatchInput
) {
  const response = await apiFetch("/expense-claims/payment-batches", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response);
  return response.json() as Promise<RecordExpenseClaimPaymentBatchResult>;
}
