import { apiFetch } from "./api-fetch";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";
import type { FundReceiptOpeningTreatment } from "./fund-account-advance.api";
export interface FundAccountSource {
  id?: string;
  amountYuan: string;
  sourceStatus: "pending" | "known";
  sourceName: string | null;
  projectStatus: "pending" | "project" | "company_daily";
  projectId: string | null;
  previousSourceBatchId?: string | null;
}
export interface FundRegisteredPayment { executionId: string; paymentId: string; code: string; amountCents: string; amountYuan: string; paidAt: string; registeredByName: string; openingEvidence: string }
export interface FundAvailableSource extends Omit<FundAccountSource, "amountYuan"> { amountYuan: string | null; reconciledAmountYuan?: string | null; pendingAllocation?: boolean; originalContributorName?: string | null; isCompanyOwnedUnadvanced?: boolean }
export interface FundBalanceRegistration {
  id: string;
  coveredExecutionIds?: string[];
  coveredPayments?: FundRegisteredPayment[];
  approvalInstanceId: string | null;
  account?: FundAccount;
  projects?: Array<{ id: string; name: string }>;
  approvalEvidence?: Array<{ actorUserId: string; representedUserId: string | null; action: string; signed: boolean; signatureVersionId: string | null; signedAt: string; metadata: Record<string, unknown> | null }>;
  version: number;
  kind:
    | "opening"
    | "correction"
    | "transfer"
    | "advance_receipt"
    | "advance_reversal"
    | "principal_return"
    | "principal_return_reversal"
    | "operational_payment"
    | "expense_payment_reversal"
    | "payment_refund"
    | "payment_correction"
    | "employee_loan_disbursement"
    | "employee_loan_repayment"
    | "employee_loan_repayment_reversal"
    | "cash_return_receipt"
    | "cash_return_reversal"
    | "non_operating_income"
    | "non_operating_income_reversal"
    | "company_pool_receipt"
    | "company_pool_receipt_reversal"
    | "offline_backfill_payment"
    | "offline_backfill_reversal"
    | "company_transfer_out"
    | "company_transfer_in"
    | "company_transfer_out_reversal"
    | "company_transfer_in_reversal"
    | "upward_remittance_receipt"
    | "upward_remittance_correction"
    | "upward_remittance_reversal"
    | "owner_direct_receipt"
    | "owner_direct_correction"
    | "owner_direct_reversal"
    | "principal_repayment_backfill"
    | "principal_repayment_backfill_reversal"
    | "bank_fee"
    | "bank_fee_reversal"
    | "outbound_loan_disbursement"
    | "outbound_loan_disbursement_reversal"
    | "outbound_loan_repayment"
    | "outbound_loan_repayment_reversal";
  status: "confirmed" | "pending_review" | "returned" | "withdrawn" | "draft" | "abandoned" | "cancelled";
  previousRegistrationId: string | null;
  balanceYuan: string | null;
  asOfDate: string;
  evidenceReference: string;
  reconciliationNote: string;
  reason: string;
  reviewNote: string | null;
  createdByName?: string;
  confirmedByName?: string | null;
  confirmedAt?: string | null;
  pendingConfiguration?: boolean;
  requiresSelfPassword?: boolean;
  canConfirm?: boolean;
  canWithdraw?: boolean;
  canEditDraft?: boolean;
  canResubmit?: boolean;
  canAbandon?: boolean;
  closedByName?: string | null;
  closeReason?: string | null;
  closedAt?: string | null;
  sources: FundAccountSource[];
}
export type FundAccountLedgerDirection = "inflow" | "outflow" | "baseline" | "none";
export type FundAccountLedgerBusinessKind =
  | "opening"
  | "correction"
  | "upward_remittance_receipt"
  | "upward_remittance_correction"
  | "upward_remittance_reversal"
  | "owner_direct_receipt"
  | "owner_direct_correction"
  | "owner_direct_reversal"
  | "expense_reimbursement"
  | "expense_payment_reversal"
  | "incidental_expense"
  | "spot_procurement_payment"
  | "contract_payment"
  | "employee_loan_disbursement"
  | "employee_loan_repayment"
  | "employee_loan_repayment_reversal"
  | "cash_return_receipt"
  | "cash_return_reversal"
  | "transfer_in"
  | "transfer_out"
  | "advance_receipt"
  | "advance_reversal"
  | "principal_return"
  | "principal_return_reversal"
  | "non_operating_income"
  | "non_operating_income_reversal"
  | "company_pool_receipt"
  | "company_pool_receipt_reversal"
  | "payment_refund"
  | "payment_correction"
  | "offline_backfill_payment"
  | "offline_backfill_reversal"
  | "company_transfer_out"
  | "company_transfer_in"
  | "company_transfer_out_reversal"
  | "company_transfer_in_reversal"
  | "principal_repayment_backfill"
  | "principal_repayment_backfill_reversal"
  | "bank_fee"
  | "bank_fee_reversal"
  | "outbound_loan_disbursement"
  | "outbound_loan_disbursement_reversal"
  | "outbound_loan_repayment"
  | "outbound_loan_repayment_reversal";
export type FundAccountLedgerBusinessKindFilter =
  | ""
  | "upward_remittance"
  | "upward_remittance_receipt"
  | "upward_remittance_correction"
  | "upward_remittance_reversal"
  | "owner_direct"
  | "owner_direct_receipt"
  | "owner_direct_correction"
  | "owner_direct_reversal"
  | "expense_reimbursement"
  | "expense_payment_reversal"
  | "incidental_expense"
  | "spot_procurement_payment"
  | "contract_payment"
  | "employee_loan"
  | "cash_return"
  | "transfer"
  | "company_transfer"
  | "advance_and_return"
  | "principal_repayment_backfill"
  | "principal_repayment_backfill_reversal"
  | "bank_fee"
  | "bank_fee_reversal"
  | "outbound_loan"
  | "outbound_loan_disbursement"
  | "outbound_loan_disbursement_reversal"
  | "outbound_loan_repayment"
  | "outbound_loan_repayment_reversal"
  | "non_operating_income"
  | "company_pool_receipt"
  | "refund_and_correction"
  | "offline_backfill"
  | "opening_and_correction";
export interface ExportFundAccountLedgerQuery {
  scopeKey?: string;
  dateFrom?: string;
  dateTo?: string;
  direction?: "" | "inflow" | "outflow";
  businessKindGroup?: FundAccountLedgerBusinessKindFilter;
  keyword?: string;
  includeNonEffective?: boolean;
  includeOpeningIncluded?: boolean;
}
export interface FundAccountLedgerSourceChange {
  sourceStatus: "pending" | "known";
  sourceName: string | null;
  projectStatus: "pending" | "project" | "company_daily";
  projectId: string | null;
  projectName: string;
  changeYuan: string;
  balanceAfterYuan: string | null;
}
export interface FundAccountLedgerEntry {
  id: string;
  entrySource:
    | "registration"
    | "contract_payment"
    | "operational_payment"
    | "employee_loan"
    | "offline_backfill"
    | "cash_return"
    | "advance_receipt"
    | "non_operating_income"
    | "company_pool_receipt"
    | "company_transfer"
    | "upward_remittance"
    | "owner_direct_receipt"
    | "principal_repayment_backfill"
    | "bank_fee"
    | "outbound_loan"
    | "outbound_loan_repayment";
  registrationId: string | null;
  executionId: string | null;
  scopeKey: string;
  accountName: string;
  accountKind: "company" | "public_cash";
  kind: string;
  businessKind: FundAccountLedgerBusinessKind;
  businessKindLabel: string;
  status: "confirmed" | "pending_review" | "returned" | "withdrawn" | "draft" | "abandoned" | "cancelled";
  statusLabel: string;
  affectsBalance: boolean;
  includedInOpening: boolean;
  direction: FundAccountLedgerDirection;
  changeYuan: string | null;
  originalAmountYuan: string | null;
  balanceAfterYuan: string | null;
  occurredDate: string;
  recordedAt: string;
  sequenceOrder: number;
  businessCode: string | null;
  projectId: string | null;
  projectName: string | null;
  summary: string;
  payerName: string;
  payeeName: string;
  reason: string;
  evidenceReference: string | null;
  reconciliationNote: string | null;
  actorName: string;
  confirmedByName: string | null;
  confirmedAt: string | null;
  reviewNote: string | null;
  closeReason: string | null;
  closedByName: string | null;
  detailPath: string | null;
  detailActionLabel: string | null;
  sourceChanges: FundAccountLedgerSourceChange[];
  coveredPaymentCount: number;
  approvalEvidence: Array<{
    actorUserId: string;
    representedUserId: string | null;
    action: string;
    signed: boolean;
    signatureVersionId: string | null;
    signedAt: string;
    metadata: Record<string, unknown> | null;
  }>;
  canConfirm: boolean;
  canWithdraw: boolean;
  canEditDraft?: boolean;
  canResubmit?: boolean;
  canAbandon?: boolean;
  pendingConfiguration: boolean;
}
export interface FundAccount {
  scopeKey: string;
  name: string;
  kind: "company" | "public_cash";
  active: boolean;
  companyEntityId: string | null;
  balanceYuan: string | null;
  currentRegistrationId: string | null;
  asOfDate: string | null;
  custodianLabel: string;
  registeredPayments?: FundRegisteredPayment[];
  unallocatedPaymentAmountYuan?: string;
  heldTransferAmountYuan?: string;
  ledgerEntries?: FundAccountLedgerEntry[];
  sources: FundAvailableSource[];
  projectBalances: Array<Pick<FundAvailableSource, "projectStatus" | "projectId" | "amountYuan">>;
  history: FundBalanceRegistration[];
  isPublicCashCustodian?: boolean;
  canRegisterPostOpeningAdvance?: boolean;
  canRegisterHistoricalAdvance?: boolean;
  canRegisterAdvance?: boolean;
  canRegisterPostOpeningCashReturn?: boolean;
  canRegisterHistoricalCashReturn?: boolean;
  canRegisterCashReturn?: boolean;
  needsCustodianSetup?: boolean;
  canRegisterCompanyOwned?: boolean;
  canRegisterBankFee?: boolean;
  canRecoverAdvance?: boolean;
  canRecoverCompanyOwned?: boolean;
  canRegisterBalance: boolean;
  canRegisterOpening: boolean;
  canRequestCorrection: boolean;
  canReview: boolean;
}
export interface FundAccountsReadModel { accounts: FundAccount[]; projects: Array<{ id: string; name: string }>; notice: string }
export interface FundAccountTabBadgeCounts { pending: number; returned: number }
export interface FundAccountTabBadges {
  offlineBackfills: FundAccountTabBadgeCounts;
  cashReturns: FundAccountTabBadgeCounts;
  advances: FundAccountTabBadgeCounts;
  nonOpIncomes: FundAccountTabBadgeCounts;
  companyPoolReceipts: FundAccountTabBadgeCounts;
  legacyDebtOffsets: { pending: number };
  principalBackfills: FundAccountTabBadgeCounts;
  bankFees: FundAccountTabBadgeCounts;
}
export interface FundReviewCommandInput { expectedApprovalInstanceId: string; idempotencyKey: string; reviewNote?: string; selfReviewReason?: string; confirmationPassword?: string }
export interface RegisterFundOpeningInput {
  scopeKey: string;
  balanceYuan: string | null;
  asOfDate: string;
  evidenceReference: string;
  reconciliationNote: string;
  reason: string;
  idempotencyKey: string;
  sources: FundAccountSource[];
  claimInitialCustody?: boolean;
}
export interface RegisterFundBalanceInput extends RegisterFundOpeningInput {
  coveredExecutionIds?: string[];
  previousRegistrationId?: string;
}
export interface UpdateFundCorrectionDraftInput {
  balanceYuan: string | null;
  asOfDate: string;
  evidenceReference: string;
  reconciliationNote: string;
  reason: string;
  sources: FundAccountSource[];
  coveredExecutionIds?: string[];
}
export interface ResubmitFundCorrectionInput {
  balanceYuan?: string | null;
  asOfDate?: string;
  evidenceReference?: string;
  reconciliationNote?: string;
  reason?: string;
  sources?: FundAccountSource[];
  coveredExecutionIds?: string[];
}
export interface AbandonFundCorrectionInput {
  reason?: string;
}
export interface UpwardRemittanceCompanyContext {
  companyEntityId: string;
  companyName: string;
  companyActive: boolean;
  accountId: string | null;
  scopeKey: string;
  hasOpening: boolean;
  currentRegistrationId: string | null;
  asOfDate: string | null;
  balanceKnown: boolean;
  balanceYuan: string | null;
  pendingReview: boolean;
  occurredOn: string | null;
  canRegisterPostOpening: boolean;
  canRegisterHistorical: boolean;
  allowedTreatments: FundReceiptOpeningTreatment[];
  recommendedTreatment: FundReceiptOpeningTreatment | null;
  blockedReason: string | null;
}
async function result<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  let code: string | null = null;
  let body: unknown = null;
  try {
    body = await response.json();
    if (body && typeof body === "object" && "code" in body && typeof (body as { code?: unknown }).code === "string") {
      code = (body as { code: string }).code;
    }
  } catch { /* Keep the Chinese fallback. */ }
  const requestId = extractResponseRequestId(response.headers, body);
  throw new CoreFlowApiError(extractApiErrorMessage(body, response.status, "资金账户办理失败", requestId), response.status, code);
}
export async function fetchUpwardRemittanceCompanyContext(
  companyEntityId: string,
  occurredAt?: string
) {
  const query = new URLSearchParams({ companyEntityId });
  if (occurredAt?.trim()) {
    query.set("occurredAt", occurredAt.trim());
  }
  return result<UpwardRemittanceCompanyContext>(
    await apiFetch(`/fund-accounts/upward-remittance/company-context?${query.toString()}`, {
      cache: "no-store"
    })
  );
}
function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
export async function exportFundAccountLedgerExcel(
  query: ExportFundAccountLedgerQuery = {}
): Promise<{ fileName: string }> {
  const search = new URLSearchParams();
  if (query.scopeKey?.trim()) search.set("scopeKey", query.scopeKey.trim());
  if (query.dateFrom?.trim()) search.set("dateFrom", query.dateFrom.trim());
  if (query.dateTo?.trim()) search.set("dateTo", query.dateTo.trim());
  if (query.direction === "inflow" || query.direction === "outflow") {
    search.set("direction", query.direction);
  }
  if (query.businessKindGroup) {
    search.set("businessKindGroup", query.businessKindGroup);
  }
  if (query.keyword?.trim()) search.set("keyword", query.keyword.trim());
  if (query.includeNonEffective !== undefined) {
    search.set("includeNonEffective", String(Boolean(query.includeNonEffective)));
  }
  if (query.includeOpeningIncluded !== undefined) {
    search.set("includeOpeningIncluded", String(Boolean(query.includeOpeningIncluded)));
  }
  const suffix = search.size ? `?${search.toString()}` : "";
  const response = await apiFetch(`/fund-account-ledger/export.xlsx${suffix}`, {
    cache: "no-store"
  });
  if (!response.ok) {
    await result<never>(response);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/iu.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : "资金业务明细账.xlsx";
  saveBlob(blob, fileName);
  return { fileName };
}
export async function fetchFundAccounts(responseIsCurrent?: () => boolean, options?: { includeSourceOwnership: boolean }) {
  const path = options?.includeSourceOwnership ? "/fund-accounts?includeSourceOwnership=true" : "/fund-accounts";
  return result<FundAccountsReadModel>(await apiFetch(path, { responseIsCurrent }));
}
export async function fetchFundAccountTabBadges(responseIsCurrent?: () => boolean) {
  return result<FundAccountTabBadges>(await apiFetch("/fund-accounts/tab-badges", { responseIsCurrent }));
}
export async function registerFundOpening(input: RegisterFundOpeningInput) { return result<FundBalanceRegistration>(await apiFetch("/fund-accounts/openings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) })); }
export async function requestFundCorrection(input: RegisterFundBalanceInput) { return result<FundBalanceRegistration>(await apiFetch("/fund-accounts/corrections", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) })); }
export async function confirmFundCorrection(id: string, input: FundReviewCommandInput) { return result<FundBalanceRegistration>(await apiFetch(`/fund-accounts/registrations/${encodeURIComponent(id)}/confirm`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) })); }
export async function fetchFundAccount(scopeKey: string) { return result<FundAccount>(await apiFetch(`/fund-accounts/${encodeURIComponent(scopeKey)}`)); }
export async function fetchFundBalanceRegistration(id: string) { return result<FundBalanceRegistration>(await apiFetch(`/fund-accounts/registrations/${encodeURIComponent(id)}`)); }
export async function returnFundCorrection(id: string, input: FundReviewCommandInput) { return result<FundBalanceRegistration>(await apiFetch(`/fund-accounts/registrations/${encodeURIComponent(id)}/return`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) })); }
export async function withdrawFundCorrection(id: string, input: FundReviewCommandInput) { return result<FundBalanceRegistration>(await apiFetch(`/fund-accounts/registrations/${encodeURIComponent(id)}/withdraw`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) })); }
export async function updateFundCorrectionDraft(id: string, input: UpdateFundCorrectionDraftInput) { return result<FundBalanceRegistration>(await apiFetch(`/fund-accounts/registrations/${encodeURIComponent(id)}/draft`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) })); }
export async function resubmitFundCorrection(id: string, input: ResubmitFundCorrectionInput = {}) { return result<FundBalanceRegistration>(await apiFetch(`/fund-accounts/registrations/${encodeURIComponent(id)}/resubmit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) })); }
export async function abandonFundCorrection(id: string, input: AbandonFundCorrectionInput = {}) { return result<FundBalanceRegistration>(await apiFetch(`/fund-accounts/registrations/${encodeURIComponent(id)}/abandon`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) })); }
export async function fetchFundReview(id: string) { return result<FundBalanceRegistration>(await apiFetch(`/fund-accounts/registrations/${encodeURIComponent(id)}/review`)); }
