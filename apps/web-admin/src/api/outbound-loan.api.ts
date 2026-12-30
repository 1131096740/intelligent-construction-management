import type {
  ContributorRollingPrincipalSummary,
  OutboundLoanBorrowerKind,
  OutboundLoanFundingChannel,
  OutboundLoanOriginAllocation,
  OutboundLoanOriginKind,
  OutboundLoanOverdueStatus,
  OutboundLoanReductionImpactPreview,
  OutboundLoanRollingLedger,
  OutboundLoanRollingSummary,
  PrincipalContributorKind,
  RoleKey,
  RollingPrincipalOriginAllocation
} from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export type {
  OutboundLoanBorrowerKind,
  OutboundLoanFundingChannel,
  OutboundLoanOriginAllocation,
  OutboundLoanOriginKind,
  OutboundLoanOverdueStatus,
  OutboundLoanReductionImpactPreview,
  OutboundLoanRollingLedger,
  OutboundLoanRollingSummary
};

export type OutboundLoanEntryMode = "approval" | "backfill";
export type OutboundLoanPreferredChannel = "company" | "public_cash";
export type OutboundLoanDeductOpeningTreatment = "post_opening_deduct" | "included_in_opening";
export type OutboundLoanAddOpeningTreatment = "post_opening_add" | "included_in_opening";
export type OutboundLoanApprovalAction = "approve" | "reject" | "return_to_previous" | "withdraw";
export type OutboundLoanFiveState =
  | "draft"
  | "pending_review"
  | "returned"
  | "confirmed"
  | "reversed"
  | "cancelled";

export type OutboundLoanStatus =
  | "draft"
  | "abandoned"
  | "approval_pending"
  | "rejected"
  | "withdrawn"
  | "approved_pending_disbursement"
  | "partially_disbursed"
  | "disbursed"
  | OutboundLoanFiveState;

export type OutboundLoanWriteOffRecordStatus =
  | "draft"
  | "abandoned"
  | "approval_pending"
  | "approved"
  | "rejected"
  | "withdrawn";

export type OutboundLoanWriteOffAction = "approve" | "reject" | "return_to_previous" | "withdraw";
export type OutboundLoanWriteOffLossAttributionScope =
  | "project_and_company_subledger"
  | "project_consolidated_only"
  | "company_daily_bad_debt_loss";

export type LoanLedgerOutboundView = "by_borrower" | "by_loan";
export type LoanLedgerCompanyTransferKind = "loan" | "repayment";
export type BilateralNetDiffDirection = "receivable" | "payable" | "balanced";

export interface OutboundLoanPrivateFile {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  canDownload?: boolean;
}

export interface OutboundLoanActorRef {
  id: string;
  name: string;
  phone?: string | null;
}

export interface OutboundLoanSourceAllocationInput {
  sourceBatchId: string;
  amountYuan: string;
}

export interface OutboundLoanAttachedBankFeeAllocationInput {
  sourceBatchId: string;
  amountYuan?: string;
  amountCents?: string;
}

export interface OutboundLoanSourceAllocationView {
  id: string;
  sourceBatchId: string;
  amountYuan: string;
  sourceBatch: {
    id: string;
    lineNo: number;
    sourceStatus: string;
    sourceName: string | null;
    projectStatus: string;
    projectId: string | null;
    amountYuan: string;
  } | null;
}

export interface OutboundLoanAttachedBankFeeSummary {
  id: string;
  code: string;
  status?: string;
  amountCents: string;
  registrationId: string | null;
}

export interface OutboundLoanBorrowerSuggestion {
  borrowerKind: OutboundLoanBorrowerKind;
  counterpartyKey: string;
  borrowerName: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
}

export interface OutboundLoanSourceBatchOption {
  id: string;
  lineNo: number;
  sourceStatus: "pending" | "known";
  sourceName: string | null;
  projectStatus: "pending" | "project" | "company_daily";
  projectId: string | null;
  amountYuan: string;
  isPendingAllocated: boolean;
}

export interface OutboundLoanBackfillGovernance {
  allowedOpeningTreatments: OutboundLoanDeductOpeningTreatment[];
  canDeductPostOpening: boolean;
  canRecordHistorical: boolean;
  directConfirmForPostOpening: boolean;
  directConfirmForHistorical: boolean;
  requiresPasswordForPostOpening: boolean;
  requiresPasswordForHistorical: boolean;
}

export interface OutboundLoanDisbursementGovernance {
  canDisburse: boolean;
  executionMode: "cashier" | "director_proxy" | "public_cash_custodian" | null;
  requiresDirectorProxyReason: boolean;
  supportsAttachedBankFee: boolean;
}

export interface OutboundLoanAccountOption {
  accountId: string;
  scopeKey: string;
  kind: "public_cash" | "company";
  name: string;
  companyEntityId: string | null;
  currentRegistrationId: string;
  asOfDate: string;
  balanceYuan: string | null;
  hasPendingCorrection: boolean;
  hasAmbiguousHold: boolean;
  isCustodian: boolean;
  backfillGovernance: OutboundLoanBackfillGovernance;
  disbursementGovernance: OutboundLoanDisbursementGovernance;
  sources: OutboundLoanSourceBatchOption[];
}

export interface OutboundLoanExternalChannelOption {
  allowed: boolean;
  directConfirm: boolean;
  requiresPassword: boolean;
}

export interface OutboundLoanOptionsResponse {
  canApplyApproval: boolean;
  canApplyCompanyLevel: boolean;
  canCreateBackfill: boolean;
  canDisburse: boolean;
  projects: Array<{ id: string; name: string; code: string | null }>;
  constructionEnterprises: Array<{ id: string; name: string }>;
  employees: Array<{ id: string; name: string; phone: string | null }>;
  existingBorrowers: OutboundLoanBorrowerSuggestion[];
  accounts: OutboundLoanAccountOption[];
  externalChannel: OutboundLoanExternalChannelOption;
}

export interface OutboundLoanApprovalDuty {
  nodeIndex: number;
  roleKeys: RoleKey[];
  requiresSelfPassword: boolean;
}

export interface OutboundLoanDisbursementRecord {
  id: string;
  code: string;
  status: string;
  fundingChannel: OutboundLoanFundingChannel;
  fundingChannelLabel: string;
  openingTreatment: OutboundLoanDeductOpeningTreatment;
  openingTreatmentLabel: string;
  anchorAsOfDate: string | null;
  accountId: string;
  scopeKey: string;
  accountNameSnapshot: string;
  companyEntityId: string | null;
  amountYuan: string;
  paidOn: string;
  paymentMethod: string;
  directorProxyReason: string | null;
  evidenceReference: string;
  voucherFile: OutboundLoanPrivateFile | null;
  voucherUploadedAt: string | null;
  note: string | null;
  registrationId: string | null;
  reversalRegistrationId: string | null;
  executedBy: OutboundLoanActorRef | null;
  executedAt: string;
  reversedAt: string | null;
  reversedBy: OutboundLoanActorRef | null;
  reversalReason: string | null;
  sourceAllocations: OutboundLoanSourceAllocationView[];
  attachedBankFee: OutboundLoanAttachedBankFeeSummary | null;
  canAttachVoucher: boolean;
  canReverse: boolean;
  reversalBlockedReason: string | null;
  currentAccountRegistrationId: string | null;
}

export interface OutboundLoanRecord {
  id: string;
  code: string;
  entryMode: OutboundLoanEntryMode;
  status: OutboundLoanStatus;
  statusLabel: string;
  revision: number;
  counterpartyKey: string;
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerNameSnapshot: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
  projectId: string | null;
  projectNameSnapshot: string | null;
  amountYuan: string;
  disbursedYuan: string;
  voidedRemainingYuan?: string;
  closedShortAt?: string | null;
  closedShortReason?: string | null;
  remainingToDisburseYuan: string;
  expectedRepayOn: string | null;
  preferredFundingChannel: OutboundLoanPreferredChannel | null;
  reason: string;
  interestNote: string | null;
  note: string | null;
  evidenceFile: OutboundLoanPrivateFile | null;
  approvalInstanceId: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  withdrawnAt: string | null;
  disbursedOn: string | null;
  fundingChannel: OutboundLoanFundingChannel | null;
  fundingChannelLabel: string | null;
  openingTreatment: OutboundLoanDeductOpeningTreatment | null;
  openingTreatmentLabel: string | null;
  anchorAsOfDate: string | null;
  accountId: string | null;
  scopeKey: string | null;
  accountNameSnapshot: string | null;
  companyEntityId: string | null;
  externalChannelLabel: string | null;
  evidenceReference: string | null;
  registrationId: string | null;
  reversalRegistrationId: string | null;
  createdBy: OutboundLoanActorRef | null;
  confirmedAt: string | null;
  confirmedBy: OutboundLoanActorRef | null;
  reviewNote: string | null;
  returnedAt: string | null;
  returnedBy: OutboundLoanActorRef | null;
  returnReason: string | null;
  cancelledAt: string | null;
  cancelledBy: OutboundLoanActorRef | null;
  cancelReason: string | null;
  reversedAt: string | null;
  reversedBy: OutboundLoanActorRef | null;
  reversalReason: string | null;
  createdAt: string;
  updatedAt: string;
  backfillAllocations: OutboundLoanSourceAllocationView[];
  attachedBankFee: OutboundLoanAttachedBankFeeSummary | null;
  disbursements: OutboundLoanDisbursementRecord[];
  origins: OutboundLoanOriginAllocation[];
  overdue: OutboundLoanOverdueStatus & { remainingPrincipalYuan?: string };
  borrowerRollingSummary: OutboundLoanRollingSummary | null;
  approvalDuties: OutboundLoanApprovalDuty[];
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  canApprove: boolean;
  canWithdraw: boolean;
  canAttachEvidence?: boolean;
  canEditDraft?: boolean;
  canAbandonDraft?: boolean;
  canResubmitApproval: boolean;
  canDisburse: boolean;
  canVoidRemaining?: boolean;
  canConfirmBackfill: boolean;
  canReturnBackfill: boolean;
  canWithdrawBackfill?: boolean;
  canEditBackfillDraft?: boolean;
  canResubmitBackfill: boolean;
  canCancelBackfill: boolean;
  canReverseBackfill: boolean;
  backfillReversalBlockedReason: string | null;
  currentAccountRegistrationId: string | null;
}

export interface OutboundLoanListResponse {
  items: OutboundLoanRecord[];
  readOnly: boolean;
}

export interface OutboundLoanDisburseResponse {
  disbursementId: string;
  attachedBankFee: OutboundLoanAttachedBankFeeSummary | null;
  loan: OutboundLoanRecord;
}

export interface OutboundLoanBorrowerOriginWithOverdue extends OutboundLoanOriginAllocation {
  overdue: OutboundLoanOverdueStatus;
  detailRoute?: string;
}

export interface OutboundLoanBorrowerSummaryItem extends OutboundLoanRollingSummary {
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerName: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
  isOverdue: boolean;
  overdueOriginCount: number;
  maxOverdueDays: number;
  overdueAmountYuan: string;
  origins: OutboundLoanBorrowerOriginWithOverdue[];
}

export interface OutboundLoanBorrowerSummariesResponse {
  asOfDate: string;
  totals: {
    borrowerCount: number;
    totalPrincipalYuan: string;
    totalConfirmedRepaymentYuan: string;
    netRemainingPrincipalYuan: string;
    excessReceivedYuan: string;
    overdueOriginCount: number;
    overdueAmountYuan: string;
  };
  items: OutboundLoanBorrowerSummaryItem[];
}

export interface ListOutboundLoansQuery {
  entryMode?: OutboundLoanEntryMode;
  status?: OutboundLoanStatus;
  counterpartyKey?: string;
  projectId?: string;
  keyword?: string;
  overdueOnly?: boolean;
  includeReversed?: boolean;
}

export interface BorrowerSummariesQuery {
  keyword?: string;
  overdueOnly?: boolean;
  onlyOutstanding?: boolean;
}

export interface CreateOutboundLoanInput {
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerBusinessPartyId?: string;
  borrowerUserId?: string;
  borrowerName?: string;
  projectId?: string;
  amountYuan: string;
  expectedRepayOn?: string;
  preferredFundingChannel: OutboundLoanPreferredChannel;
  reason: string;
  interestNote?: string;
  note?: string;
  evidenceFileId?: string;
  idempotencyKey: string;
}

export interface ResubmitOutboundLoanInput {
  expectedRevision: number;
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerBusinessPartyId?: string;
  borrowerUserId?: string;
  borrowerName?: string;
  projectId?: string;
  amountYuan: string;
  expectedRepayOn?: string;
  preferredFundingChannel: OutboundLoanPreferredChannel;
  reason: string;
  interestNote?: string;
  note?: string;
  evidenceFileId?: string;
}

export type SaveOutboundLoanDraftInput = ResubmitOutboundLoanInput;

export interface AbandonOutboundLoanDraftInput {
  expectedRevision: number;
  reason?: string;
}

export interface ActOutboundLoanInput {
  action: OutboundLoanApprovalAction;
  expectedRevision: number;
  nodeIndex?: number;
  reason?: string;
  confirmationPassword?: string;
}

export interface AttachOutboundLoanEvidenceInput {
  evidenceFileId: string;
}

export interface DisburseOutboundLoanInput {
  scopeKey: string;
  openingTreatment: OutboundLoanDeductOpeningTreatment;
  expectedRegistrationId?: string;
  amountYuan: string;
  paidOn: string;
  paymentMethod: string;
  evidenceReference: string;
  voucherFileId?: string;
  note?: string;
  sourceAllocations?: OutboundLoanSourceAllocationInput[];
  autoAllocateSources?: boolean;
  directorProxyReason?: string;
  confirmationPassword?: string;
  bankFeeCents?: string;
  feeSourceAllocations?: OutboundLoanAttachedBankFeeAllocationInput[];
  voidRemainingAfterPayment?: boolean;
  voidRemainingReason?: string;
  idempotencyKey: string;
}

export interface UploadDisbursementVoucherInput {
  voucherFileId: string;
}

export interface ReverseOutboundLoanDisbursementInput {
  idempotencyKey: string;
  reason: string;
  confirmationPassword: string;
  expectedRegistrationId?: string;
}

export interface CreateOutboundLoanBackfillInput {
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerBusinessPartyId?: string;
  borrowerUserId?: string;
  borrowerName?: string;
  projectId?: string;
  amountYuan: string;
  disbursedOn: string;
  expectedRepayOn?: string;
  fundingChannel: OutboundLoanFundingChannel;
  openingTreatment: OutboundLoanDeductOpeningTreatment;
  scopeKey?: string;
  externalChannelLabel?: string;
  expectedRegistrationId?: string;
  sourceAllocations?: OutboundLoanSourceAllocationInput[];
  autoAllocateSources?: boolean;
  reason: string;
  interestNote?: string;
  evidenceReference: string;
  evidenceFileId?: string;
  note?: string;
  confirmationPassword?: string;
  bankFeeCents?: string;
  feeSourceAllocations?: OutboundLoanAttachedBankFeeAllocationInput[];
  idempotencyKey: string;
}

export interface ConfirmOutboundLoanBackfillInput {
  expectedRevision: number;
  reviewNote: string;
  confirmationPassword?: string;
  expectedRegistrationId?: string;
  sourceAllocations?: OutboundLoanSourceAllocationInput[];
  autoAllocateSources?: boolean;
  bankFeeCents?: string;
  feeSourceAllocations?: OutboundLoanAttachedBankFeeAllocationInput[];
}

export interface ReturnOutboundLoanBackfillInput {
  expectedRevision: number;
  returnReason: string;
}

export interface ResubmitOutboundLoanBackfillInput {
  expectedRevision: number;
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerBusinessPartyId?: string;
  borrowerUserId?: string;
  borrowerName?: string;
  projectId?: string;
  amountYuan: string;
  disbursedOn: string;
  expectedRepayOn?: string;
  fundingChannel: OutboundLoanFundingChannel;
  openingTreatment: OutboundLoanDeductOpeningTreatment;
  scopeKey?: string;
  externalChannelLabel?: string;
  expectedRegistrationId?: string;
  sourceAllocations?: OutboundLoanSourceAllocationInput[];
  autoAllocateSources?: boolean;
  reason: string;
  interestNote?: string;
  evidenceReference: string;
  evidenceFileId?: string;
  note?: string;
}

export interface WithdrawOutboundLoanBackfillInput {
  expectedRevision: number;
  reason?: string;
}

export type SaveOutboundLoanBackfillDraftInput = ResubmitOutboundLoanBackfillInput;

export interface CancelOutboundLoanBackfillInput {
  expectedRevision: number;
  cancelReason?: string;
}

export interface ReverseOutboundLoanBackfillInput {
  idempotencyKey: string;
  reason: string;
  confirmationPassword: string;
  expectedRegistrationId?: string;
}

// =============================================================================
// Outbound Loan Repayments Types
// =============================================================================

export interface OutboundLoanRepaymentAccountOption {
  accountId: string;
  scopeKey: string;
  kind: "public_cash" | "company";
  name: string;
  companyEntityId: string | null;
  currentRegistrationId: string;
  asOfDate: string;
  balanceYuan: string | null;
  hasPendingCorrection: boolean;
  isCustodian: boolean;
  allowedOpeningTreatments: OutboundLoanAddOpeningTreatment[];
  canAddPostOpening: boolean;
  canRecordHistorical: boolean;
  directConfirmForPostOpening: boolean;
  directConfirmForHistorical: boolean;
  requiresPasswordForPostOpening: boolean;
  requiresPasswordForHistorical: boolean;
}

export interface OutboundLoanRepaymentBorrowerOption extends OutboundLoanRollingSummary {
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerName: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
}

export interface OutboundLoanRepaymentOptionsResponse {
  projects: Array<{ id: string; name: string; code: string | null }>;
  constructionEnterprises: Array<{ id: string; name: string }>;
  employees: Array<{ id: string; name: string; phone: string | null }>;
  existingBorrowers: OutboundLoanBorrowerSuggestion[];
  accounts: OutboundLoanRepaymentAccountOption[];
  externalChannel: OutboundLoanExternalChannelOption;
  borrowerSummaries: OutboundLoanRepaymentBorrowerOption[];
}

export interface OutboundLoanBorrowerPreviewResponse {
  counterpartyKey: string;
  borrower: {
    borrowerKind: OutboundLoanBorrowerKind;
    borrowerName: string;
    borrowerBusinessPartyId: string | null;
    borrowerUserId: string | null;
  } | null;
  ledger: OutboundLoanRollingLedger;
  preview: OutboundLoanReductionImpactPreview | null;
  overdueSummary: {
    overdueOriginCount: number;
    maxOverdueDays: number;
    overdueAmountYuan: string;
  };
}

export interface OutboundLoanRepaymentRecord {
  id: string;
  code: string;
  status: OutboundLoanFiveState;
  statusLabel: string;
  revision: number;
  counterpartyKey: string;
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerNameSnapshot: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
  projectId: string | null;
  projectNameSnapshot: string | null;
  amountYuan: string;
  receivedOn: string;
  receiptChannel: OutboundLoanFundingChannel;
  receiptChannelLabel: string;
  openingTreatment: OutboundLoanAddOpeningTreatment;
  openingTreatmentLabel: string;
  anchorAsOfDate: string | null;
  accountId: string | null;
  scopeKey: string | null;
  accountNameSnapshot: string | null;
  companyEntityId: string | null;
  externalChannelLabel: string | null;
  thirdPartyPayerEnabled: boolean;
  actualPayerName: string | null;
  thirdPartyPayerBasis: string | null;
  evidenceReference: string;
  evidenceFile: OutboundLoanPrivateFile | null;
  note: string | null;
  registrationId: string | null;
  sourceBatchId: string | null;
  reversalRegistrationId: string | null;
  createdBy: OutboundLoanActorRef | null;
  confirmedAt: string | null;
  confirmedBy: OutboundLoanActorRef | null;
  reviewNote: string | null;
  returnedAt: string | null;
  returnedBy: OutboundLoanActorRef | null;
  returnReason: string | null;
  cancelledAt: string | null;
  cancelledBy: OutboundLoanActorRef | null;
  cancelReason: string | null;
  reversedAt: string | null;
  reversedBy: OutboundLoanActorRef | null;
  reversalReason: string | null;
  createdAt: string;
  updatedAt: string;
  borrowerRollingSummary: OutboundLoanRollingSummary | null;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  canConfirm: boolean;
  canReturn: boolean;
  canWithdraw?: boolean;
  canEditDraft?: boolean;
  canResubmit: boolean;
  canCancel: boolean;
  canReverse: boolean;
  reversalBlockedReason: string | null;
  currentAccountRegistrationId: string | null;
}

export interface OutboundLoanRepaymentListResponse {
  items: OutboundLoanRepaymentRecord[];
  readOnly: boolean;
}

export interface BorrowerRepaymentPreviewQuery {
  counterpartyKey: string;
  amountYuan?: string;
  excludeRepaymentId?: string;
}

export interface ListOutboundLoanRepaymentsQuery {
  status?: OutboundLoanFiveState;
  receiptChannel?: OutboundLoanFundingChannel;
  openingTreatment?: OutboundLoanAddOpeningTreatment;
  scopeKey?: string;
  counterpartyKey?: string;
  keyword?: string;
  includeReversed?: boolean;
}

export interface CreateOutboundLoanRepaymentInput {
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerBusinessPartyId?: string;
  borrowerUserId?: string;
  borrowerName?: string;
  projectId?: string;
  amountYuan: string;
  receivedOn: string;
  receiptChannel: OutboundLoanFundingChannel;
  openingTreatment: OutboundLoanAddOpeningTreatment;
  scopeKey?: string;
  externalChannelLabel?: string;
  expectedRegistrationId?: string;
  thirdPartyPayerEnabled?: boolean;
  actualPayerName?: string;
  thirdPartyPayerBasis?: string;
  evidenceReference: string;
  evidenceFileId?: string;
  note?: string;
  confirmationPassword?: string;
  idempotencyKey: string;
}

export interface ConfirmOutboundLoanRepaymentInput {
  expectedRevision: number;
  reviewNote: string;
  confirmationPassword?: string;
  expectedRegistrationId?: string;
}

export interface ReturnOutboundLoanRepaymentInput {
  expectedRevision: number;
  returnReason: string;
}

export interface ResubmitOutboundLoanRepaymentInput {
  expectedRevision: number;
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerBusinessPartyId?: string;
  borrowerUserId?: string;
  borrowerName?: string;
  projectId?: string;
  amountYuan: string;
  receivedOn: string;
  receiptChannel: OutboundLoanFundingChannel;
  openingTreatment: OutboundLoanAddOpeningTreatment;
  scopeKey?: string;
  externalChannelLabel?: string;
  expectedRegistrationId?: string;
  thirdPartyPayerEnabled?: boolean;
  actualPayerName?: string;
  thirdPartyPayerBasis?: string;
  evidenceReference: string;
  evidenceFileId?: string;
  note?: string;
}

export interface WithdrawOutboundLoanRepaymentInput {
  expectedRevision: number;
  reason?: string;
}

export type SaveOutboundLoanRepaymentDraftInput = ResubmitOutboundLoanRepaymentInput;

export interface CancelOutboundLoanRepaymentInput {
  expectedRevision: number;
  cancelReason?: string;
}

export interface ReverseOutboundLoanRepaymentInput {
  idempotencyKey: string;
  reason: string;
  confirmationPassword: string;
  expectedRegistrationId?: string;
}

// =============================================================================
// Outbound Loan Write-Offs Types
// =============================================================================

export interface OutboundLoanWriteOffEligibleOrigin {
  originKind: OutboundLoanOriginKind;
  outboundLoanId: string | null;
  outboundLoanDisbursementId: string | null;
  originId: string;
  code: string | null;
  counterpartyKey: string;
  borrowerKind: OutboundLoanBorrowerKind | null;
  borrowerName: string;
  projectId: string | null;
  projectName: string | null;
  occurredOn: string;
  fundingChannel: OutboundLoanFundingChannel;
  fundingChannelLabel: string;
  sourceCompanyEntityId: string | null;
  sourceCompanyEntityName: string | null;
  principalYuan: string;
  confirmedWriteOffYuan: string;
  pendingWriteOffYuan: string;
  remainingPrincipalYuan: string;
  availableForWriteOffYuan: string;
  borrowerNetRemainingPrincipalYuan: string;
}

export interface OutboundLoanWriteOffOptionsResponse {
  eligibleOrigins: OutboundLoanWriteOffEligibleOrigin[];
}

export interface OutboundLoanWriteOffApprovalLog {
  id: string;
  action: string;
  comment: string | null;
  approvedRoleKey: string | null;
  actorUserId: string;
  createdAt: string;
}

export interface OutboundLoanWriteOffRecord {
  id: string;
  code: string;
  status: OutboundLoanWriteOffRecordStatus;
  statusLabel: string;
  outboundLoanId: string;
  outboundLoanCode: string;
  originKind: OutboundLoanOriginKind;
  outboundLoanDisbursementId: string | null;
  outboundLoanDisbursementCode: string | null;
  counterpartyKey: string;
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerName: string;
  projectId: string | null;
  projectName: string | null;
  lossAttributionScope: OutboundLoanWriteOffLossAttributionScope;
  fundingChannel: OutboundLoanFundingChannel;
  fundingChannelLabel: string;
  sourceCompanyEntityId: string | null;
  sourceCompanyEntityName: string | null;
  amountYuan: string;
  reason: string;
  note: string | null;
  evidenceFileId: string | null;
  evidenceFile: OutboundLoanPrivateFile | null;
  approvalInstanceId: string | null;
  operatingFactId: string | null;
  operatingImpactEntryId: string | null;
  requestedByUserId: string;
  requestedBy: OutboundLoanActorRef | null;
  approvedByUserId: string | null;
  approvedBy: OutboundLoanActorRef | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  withdrawnAt: string | null;
  createdAt: string;
  updatedAt: string;
  approvalDuties: OutboundLoanApprovalDuty[];
  approvalLogs: OutboundLoanWriteOffApprovalLog[];
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  canApprove: boolean;
  canWithdraw: boolean;
  canAttachEvidence?: boolean;
  canEditDraft?: boolean;
  canResubmit?: boolean;
  canAbandon?: boolean;
  canViewBorrowerLedger: boolean;
}

export interface OutboundLoanWriteOffListResponse {
  items: OutboundLoanWriteOffRecord[];
}

export interface ListOutboundLoanWriteOffsQuery {
  status?: OutboundLoanWriteOffRecordStatus;
  outboundLoanId?: string;
  counterpartyKey?: string;
  projectId?: string;
  keyword?: string;
}

export interface CreateOutboundLoanWriteOffInput {
  outboundLoanId: string;
  originKind: OutboundLoanOriginKind;
  outboundLoanDisbursementId?: string;
  amountYuan: string;
  reason: string;
  note?: string;
  evidenceFileId?: string;
  idempotencyKey: string;
}

export interface ActOutboundLoanWriteOffInput {
  action: OutboundLoanWriteOffAction;
  reason?: string;
  nodeIndex?: number;
  confirmationPassword?: string;
}

export interface UpdateOutboundLoanWriteOffDraftInput {
  outboundLoanId?: string;
  originKind?: OutboundLoanOriginKind;
  outboundLoanDisbursementId?: string | null;
  amountYuan?: string;
  reason?: string;
  note?: string | null;
  evidenceFileId?: string | null;
}

export type ResubmitOutboundLoanWriteOffInput = UpdateOutboundLoanWriteOffDraftInput;

export interface AbandonOutboundLoanWriteOffInput {
  reason?: string;
}

// =============================================================================
// Loan Bilateral Offsets Types
// =============================================================================

export interface LoanBilateralOffsetCandidate {
  counterpartyKey: string;
  counterpartyKind: OutboundLoanBorrowerKind;
  counterpartyId: string | null;
  counterpartyName: string;
  outboundTotalPrincipalYuan: string;
  outboundNetRemainingYuan: string;
  outboundConfirmedBilateralOffsetYuan: string;
  inboundTotalPrincipalYuan: string;
  inboundFormalOccupiedYuan: string;
  inboundNetRemainingYuan: string;
  inboundAvailableForOffsetYuan: string;
  inboundConfirmedBilateralOffsetYuan: string;
  maxOffsetYuan: string;
  referenceNetDiffYuan: string;
  referenceNetDirection: "they_owe_us" | "we_owe_them" | "balanced";
}

export interface LoanBilateralOffsetOptionsResponse {
  candidates: LoanBilateralOffsetCandidate[];
  defaultOffsetOn: string;
  actorPermissions: {
    canDirectConfirm: boolean;
    canSubmitForReview: boolean;
    canReview: boolean;
    canReverse: boolean;
  };
}

export interface LoanBilateralOffsetRecord {
  id: string;
  code: string;
  status: OutboundLoanFiveState;
  statusLabel: string;
  revision: number;
  counterpartyKey: string;
  counterpartyKind: OutboundLoanBorrowerKind;
  counterpartyId: string | null;
  counterpartyName: string;
  amountYuan: string;
  offsetOn: string;
  basisText: string;
  note: string | null;
  evidenceFileId: string | null;
  evidenceFile: OutboundLoanPrivateFile | null;
  createdByUserId: string;
  createdBy: OutboundLoanActorRef | null;
  confirmedAt: string | null;
  confirmedBy: OutboundLoanActorRef | null;
  reviewNote: string | null;
  returnedAt: string | null;
  returnedBy: OutboundLoanActorRef | null;
  returnReason: string | null;
  cancelledAt: string | null;
  cancelledBy: OutboundLoanActorRef | null;
  cancelReason: string | null;
  reversedAt: string | null;
  reversedBy: OutboundLoanActorRef | null;
  reversalReason: string | null;
  createdAt: string;
  updatedAt: string;
  canConfirm: boolean;
  canReturn: boolean;
  canWithdraw?: boolean;
  canEditDraft?: boolean;
  canResubmit: boolean;
  canCancel: boolean;
  canReverse: boolean;
}

export interface LoanBilateralOffsetDetail extends LoanBilateralOffsetRecord {
  outboundRollingSummary?: OutboundLoanRollingSummary;
  inboundRollingSummary?: ContributorRollingPrincipalSummary;
  inboundBilateralSummary?: {
    totalConfirmedYuan: string;
    confirmedCount: number;
    totalPendingYuan: string;
    pendingCount: number;
  };
}

export interface LoanBilateralOffsetListResponse {
  items: LoanBilateralOffsetRecord[];
}

export interface ListLoanBilateralOffsetsQuery {
  status?: OutboundLoanFiveState;
  counterpartyKey?: string;
  keyword?: string;
  includeReversed?: boolean;
}

export interface CreateLoanBilateralOffsetInput {
  counterpartyKey: string;
  amountYuan: string;
  offsetOn?: string;
  basisText: string;
  note?: string;
  evidenceFileId?: string;
  idempotencyKey: string;
  confirmationPassword?: string;
}

export interface ConfirmLoanBilateralOffsetInput {
  expectedRevision: number;
  confirmationPassword: string;
  reviewNote?: string;
}

export interface ReturnLoanBilateralOffsetInput {
  expectedRevision: number;
  returnReason: string;
}

export interface WithdrawLoanBilateralOffsetInput {
  expectedRevision: number;
  reason?: string;
}

export interface ResubmitLoanBilateralOffsetInput {
  expectedRevision: number;
  counterpartyKey?: string;
  amountYuan: string;
  offsetOn?: string;
  basisText: string;
  note?: string;
  evidenceFileId?: string;
  keepExistingEvidenceFile?: boolean;
}

export type SaveLoanBilateralOffsetDraftInput = ResubmitLoanBilateralOffsetInput;

export interface CancelLoanBilateralOffsetInput {
  expectedRevision: number;
  cancelReason?: string;
}

export interface ReverseLoanBilateralOffsetInput {
  expectedRevision: number;
  reason: string;
  confirmationPassword: string;
  idempotencyKey: string;
}

// =============================================================================
// Unified Loan Ledger Read Models (`/loan-ledgers/*`)
// =============================================================================

export interface LoanLedgerBilateralMatch {
  counterpartyKey: string;
  counterpartyKind: OutboundLoanBorrowerKind;
  counterpartyName: string;
  outboundNetRemainingYuan: string;
  inboundNetRemainingYuan: string;
  inboundFormalReservedYuan: string;
  inboundAvailableForOffsetYuan: string;
  maxBilateralOffsetYuan: string;
  referenceNetDiffYuan: string;
  signedNetDiffYuan: string;
  netDiffDirection: BilateralNetDiffDirection;
  netDiffDirectionLabel: string;
  canCreateBilateralOffset: boolean;
}

export interface LoanLedgerInternalTransferSummary {
  excludedFromExternalTotals: true;
  isolationNotice: string;
  netOutstandingBalanceYuan: string;
  totalLoanedYuan: string;
  totalRepaidYuan: string;
  inTransitYuan: string;
  loanRecordCount: number;
  repaymentRecordCount: number;
  totalRecordCount: number;
  outstandingLoanCount: number;
}

export interface LoanLedgerInternalCompanyAdvanceSummary {
  excludedFromExternalTotals: true;
  contributorCount: number;
  outstandingContributorCount: number;
  totalPrincipalYuan: string;
  totalFormalPaidYuan: string;
  totalFormalReservedYuan: string;
  totalFormalOccupiedYuan: string;
  totalBackfillRepaidYuan: string;
  totalBilateralOffsetYuan: string;
  totalBackfillAllocatedYuan: string;
  pendingBackfillYuan: string;
  pendingBilateralOffsetYuan: string;
  excessRepaidYuan: string;
  netRemainingPrincipalYuan: string;
  totalAvailableForFormalApplyYuan: string;
}

export interface LoanLedgerSummaryResponse {
  asOfDate: string;
  receivableTotalYuan: string;
  payableTotalYuan: string;

  outboundLoanNetRemainingYuan: string;
  outboundTotalPrincipalYuan: string;
  outboundConfirmedWriteOffYuan: string;
  outboundPendingWriteOffYuan: string;
  outboundConfirmedRepaymentYuan: string;
  outboundConfirmedContractOffsetYuan: string;
  outboundConfirmedBilateralOffsetYuan: string;
  outboundExcessReceivedYuan: string;
  outboundBorrowerCount: number;
  outboundOutstandingBorrowerCount: number;
  overdueCount: number;
  overdueOriginCount: number;
  overdueAmountYuan: string;

  employeeLoanBalanceYuan: string;
  employeeLoanOutstandingCount: number;
  employeeLoanAccountCount: number;
  employeeLoanReservedOffsetYuan: string;

  inboundAdvanceNetRemainingYuan: string;
  inboundTotalPrincipalYuan: string;
  inboundFormalPaidYuan: string;
  inboundFormalReservedYuan: string;
  inboundBackfillRepaidYuan: string;
  inboundBilateralOffsetYuan: string;
  inboundAvailableForOffsetYuan: string;
  inboundExcessRepaidYuan: string;
  inboundContributorCount: number;
  inboundOutstandingContributorCount: number;

  receivable: {
    totalYuan: string;
    outboundLoanNetRemainingYuan: string;
    overdueCount: number;
    overdueOriginCount: number;
    overdueAmountYuan: string;
    outboundExcessReceivedYuan: string;
    employeeLoanBalanceYuan: string;
    employeeLoanOutstandingCount: number;
    employeeLoanReservedOffsetYuan: string;
  };
  payable: {
    totalYuan: string;
    inboundAdvanceNetRemainingYuan: string;
    inboundFormalReservedYuan: string;
    inboundExcessRepaidYuan: string;
    inboundAvailableForOffsetYuan: string;
  };

  companyInternalTransferLoanSummary: LoanLedgerInternalTransferSummary;
  internalCompanyAdvanceSummary?: LoanLedgerInternalCompanyAdvanceSummary;

  bilateralMatchCount: number;
  bilateralMatches: LoanLedgerBilateralMatch[];
}

export interface LoanLedgerOutboundBorrowerItem extends OutboundLoanRollingSummary {
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerName: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
  loanCount: number;
  isOverdue: boolean;
  overdueCount: number;
  overdueOriginCount: number;
  maxOverdueDays: number;
  overdueAmountYuan: string;
  origins: Array<
    OutboundLoanOriginAllocation & {
      overdue: OutboundLoanOverdueStatus;
      detailRoute: string;
    }
  >;
}

export interface LoanLedgerOutboundLoanItem {
  id: string;
  code: string;
  entryMode: OutboundLoanEntryMode;
  status: OutboundLoanStatus;
  statusLabel: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  counterpartyKey: string;
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerName: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
  projectId: string | null;
  projectName: string;
  amountYuan: string;
  disbursedYuan: string;
  confirmedPrincipalYuan: string;
  confirmedWriteOffYuan: string;
  pendingWriteOffYuan: string;
  collectiblePrincipalYuan: string;
  allocatedReductionYuan: string;
  remainingPrincipalYuan: string;
  availableForWriteOffYuan: string;
  counterpartyExcessReceivedYuan: string;
  disbursedOn: string | null;
  expectedRepayOn: string | null;
  reason: string;
  overdue: OutboundLoanOverdueStatus;
  isOverdue: boolean;
  overdueDays: number;
  origins: Array<
    OutboundLoanOriginAllocation & {
      overdue: OutboundLoanOverdueStatus;
    }
  >;
  detailRoute: string;
  createdAt: string;
}

export interface LoanLedgerOutboundByBorrowerResponse {
  view: "by_borrower";
  asOfDate: string;
  totals: {
    borrowerCount: number;
    totalPrincipalYuan: string;
    totalConfirmedWriteOffYuan: string;
    totalPendingWriteOffYuan: string;
    totalConfirmedRepaymentYuan: string;
    totalConfirmedContractOffsetYuan: string;
    totalConfirmedBilateralOffsetYuan: string;
    totalAllocatedReductionYuan: string;
    netRemainingPrincipalYuan: string;
    excessReceivedYuan: string;
    overdueCount: number;
    overdueOriginCount: number;
    overdueAmountYuan: string;
  };
  items: LoanLedgerOutboundBorrowerItem[];
}

export interface LoanLedgerOutboundByLoanResponse {
  view: "by_loan";
  asOfDate: string;
  totals: {
    loanCount: number;
    totalLoanAmountYuan: string;
    totalPrincipalYuan: string;
    totalConfirmedWriteOffYuan: string;
    totalPendingWriteOffYuan: string;
    totalAllocatedReductionYuan: string;
    netRemainingPrincipalYuan: string;
    overdueCount: number;
    overdueAmountYuan: string;
  };
  items: LoanLedgerOutboundLoanItem[];
}

export type LoanLedgerOutboundResponse =
  | LoanLedgerOutboundByBorrowerResponse
  | LoanLedgerOutboundByLoanResponse;

export interface LoanLedgerEmployeeLoanClaimBrief {
  id: string;
  code: string;
  status: string;
  requestedAmountYuan: string;
  fundedAmountYuan: string;
  expectedClearanceOn: string | null;
  reason: string;
  detailRoute: string;
}

export interface LoanLedgerEmployeeLoanItem {
  loanAccountId: string;
  userId: string;
  employeeName: string;
  scopeKey: string;
  scopeType: "project" | "company_general";
  projectId: string | null;
  projectName: string;
  companyEntityId: string | null;
  companyEntityName: string | null;
  fundedAmountYuan: string;
  offsetAmountYuan: string;
  repaidAmountYuan: string;
  reservedOffsetAmountYuan: string;
  balanceAmountYuan: string;
  expectedClearanceOn: string | null;
  isOverdue: boolean;
  overdueDays: number;
  claimCount: number;
  latestClaimId: string | null;
  latestClaimCode: string | null;
  latestClaimStatus: string | null;
  detailRoute: string;
  claims: LoanLedgerEmployeeLoanClaimBrief[];
  updatedAt: string;
}

export interface LoanLedgerEmployeeLoansResponse {
  asOfDate: string;
  totals: {
    accountCount: number;
    outstandingCount: number;
    totalFundedYuan: string;
    totalOffsetYuan: string;
    totalRepaidYuan: string;
    totalReservedOffsetYuan: string;
    totalBalanceYuan: string;
  };
  items: LoanLedgerEmployeeLoanItem[];
}

export interface LoanLedgerInboundItem {
  contributorKey: string;
  contributorKind: PrincipalContributorKind;
  contributorName: string;
  contributorId: string | null;
  totalPrincipalYuan: string;
  totalFormalPaidYuan: string;
  totalFormalReservedYuan: string;
  totalFormalOccupiedYuan: string;
  totalBackfillRepaidYuan: string;
  totalBilateralOffsetYuan: string;
  totalCombinedBackfillAndBilateralYuan: string;
  totalBackfillAllocatedYuan: string;
  pendingBackfillYuan: string;
  pendingBilateralOffsetYuan: string;
  excessRepaidYuan: string;
  netRemainingPrincipalYuan: string;
  totalAvailableForFormalApplyYuan: string;
  availableForOffsetYuan: string;
  originCount: number;
  confirmedBackfillCount: number;
  confirmedBilateralOffsetCount: number;
  pendingBackfillCount: number;
  pendingBilateralOffsetCount: number;
  detailRoute: string;
  origins: Array<RollingPrincipalOriginAllocation & { detailRoute: string }>;
}

export interface LoanLedgerInboundResponse {
  totals: {
    contributorCount: number;
    totalPrincipalYuan: string;
    totalFormalPaidYuan: string;
    totalFormalReservedYuan: string;
    totalFormalOccupiedYuan: string;
    totalBackfillRepaidYuan: string;
    totalBilateralOffsetYuan: string;
    totalBackfillAllocatedYuan: string;
    pendingBackfillYuan: string;
    pendingBilateralOffsetYuan: string;
    excessRepaidYuan: string;
    netRemainingPrincipalYuan: string;
    totalAvailableForFormalApplyYuan: string;
  };
  items: LoanLedgerInboundItem[];
}

export interface LoanLedgerCompanyTransferItem {
  id: string;
  code: string;
  kind: LoanLedgerCompanyTransferKind;
  kindLabel: string;
  protocolVersion: number;
  status: string;
  statusLabel: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  sourceCompanyId: string;
  sourceCompanyName: string;
  destinationCompanyId: string;
  destinationCompanyName: string;
  repaymentDebtorCompanyId: string | null;
  repaymentDebtorCompanyName: string | null;
  sourceProjectId: string | null;
  sourceProjectName: string;
  destinationProjectId: string | null;
  destinationProjectName: string;
  originalTransferId: string | null;
  originalTransferCode: string | null;
  isLoanRepayment: boolean;
  amountYuan: string;
  sentYuan: string;
  receivedYuan: string;
  returnedYuan: string;
  netReceivedYuan: string;
  inTransitYuan: string;
  repaidAgainstLoanYuan: string | null;
  remainingLoanYuan: string | null;
  reason: string;
  excludedFromExternalTotals: true;
  detailRoute: string;
  createdAt: string;
}

export interface LoanLedgerCompanyBalanceItem {
  companyId: string;
  companyName: string;
  projectId: string | null;
  projectName: string;
  receivableYuan: string;
  payableYuan: string;
  inTransitYuan: string;
}

export interface LoanLedgerCompanyTransfersResponse {
  excludedFromExternalTotals: true;
  isolationNotice: string;
  summary: LoanLedgerInternalTransferSummary;
  companyBalances: LoanLedgerCompanyBalanceItem[];
  items: LoanLedgerCompanyTransferItem[];
  internalCompanyAdvanceSummary?: LoanLedgerInternalCompanyAdvanceSummary;
  internalCompanyAdvances?: LoanLedgerInboundItem[];
}

export interface LoanLedgerOutboundQuery {
  view?: LoanLedgerOutboundView;
  keyword?: string;
  overdueOnly?: boolean;
  onlyOutstanding?: boolean;
  entryMode?: OutboundLoanEntryMode;
  status?: OutboundLoanStatus;
  counterpartyKey?: string;
  projectId?: string;
  includeReversed?: boolean;
}

export interface LoanLedgerEmployeeLoansQuery {
  keyword?: string;
  onlyOutstanding?: boolean;
  projectId?: string;
}

export interface LoanLedgerInboundQuery {
  keyword?: string;
  onlyOutstanding?: boolean;
  contributorKey?: string;
}

export interface LoanLedgerCompanyTransfersQuery {
  keyword?: string;
  kind?: LoanLedgerCompanyTransferKind;
  onlyOutstanding?: boolean;
  companyId?: string;
}

// =============================================================================
// Error Parsing Helper
// =============================================================================

async function parseJson<T>(response: Response, fallback: string): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => null);
  const requestId = extractResponseRequestId(response.headers, body);
  throw new Error(extractApiErrorMessage(body, response.status, fallback, requestId));
}

// =============================================================================
// 1. Outbound Loans (`/outbound-loans/*`)
// =============================================================================

export async function fetchOutboundLoanOptions(): Promise<OutboundLoanOptionsResponse> {
  return parseJson<OutboundLoanOptionsResponse>(
    await apiFetch("/outbound-loans/options", { cache: "no-store" }),
    "对外出借表单选项读取失败，请刷新后重试"
  );
}

export async function fetchOutboundLoanDetail(id: string): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/${encodeURIComponent(id)}`, { cache: "no-store" }),
    "对外出借单据详情读取失败，请刷新后重试"
  );
}

export async function uploadOutboundLoanEvidenceFile(
  file: File,
  idempotencyKey: string
): Promise<OutboundLoanPrivateFile> {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJson<OutboundLoanPrivateFile>(
    await apiFetch("/outbound-loans/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "对外出借协议或借条附件上传失败，请重新选择文件"
  );
}

export async function uploadOutboundLoanDisbursementVoucherFile(
  file: File,
  idempotencyKey: string
): Promise<OutboundLoanPrivateFile> {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJson<OutboundLoanPrivateFile>(
    await apiFetch("/outbound-loans/disbursement-voucher-uploads", {
      method: "POST",
      body: form
    }),
    "对外出借放款回单上传失败，请重新选择文件"
  );
}

export async function createOutboundLoan(
  input: CreateOutboundLoanInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch("/outbound-loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "发起对外出借申请失败，请核对内容后重试"
  );
}

export async function actOutboundLoanApproval(
  id: string,
  input: ActOutboundLoanInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/${encodeURIComponent(id)}/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "对外出借审批动作执行失败，请刷新后重试"
  );
}

export async function saveOutboundLoanDraft(
  id: string,
  input: SaveOutboundLoanDraftInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "保存对外出借草稿失败，请核对内容后重试"
  );
}

export async function resubmitOutboundLoan(
  id: string,
  input: ResubmitOutboundLoanInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/${encodeURIComponent(id)}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "修改重提对外出借申请失败，请核对内容后重试"
  );
}

export async function abandonOutboundLoanDraft(
  id: string,
  input: AbandonOutboundLoanDraftInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/${encodeURIComponent(id)}/abandon`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "放弃对外出借草稿失败，请刷新后重试"
  );
}

export async function attachOutboundLoanEvidenceFile(
  id: string,
  input: AttachOutboundLoanEvidenceInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/${encodeURIComponent(id)}/evidence-file`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "补传对外出借协议附件失败，请刷新后重试"
  );
}

export async function disburseOutboundLoan(
  id: string,
  input: DisburseOutboundLoanInput
): Promise<OutboundLoanDisburseResponse> {
  return parseJson<OutboundLoanDisburseResponse>(
    await apiFetch(`/outbound-loans/${encodeURIComponent(id)}/disbursements`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "对外出借放款登记失败，请核对账户状态与金额后重试"
  );
}

export async function voidOutboundLoanRemaining(
  id: string,
  input: { reason: string; confirmationPassword: string }
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/${encodeURIComponent(id)}/void-remaining`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "作废对外出借未放款额度失败，请刷新后重试"
  );
}

export async function attachOutboundLoanDisbursementVoucher(
  id: string,
  disbursementId: string,
  input: UploadDisbursementVoucherInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(
      `/outbound-loans/${encodeURIComponent(id)}/disbursements/${encodeURIComponent(disbursementId)}/voucher`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    ),
    "补传放款回单失败，请刷新后重试"
  );
}

export async function reverseOutboundLoanDisbursement(
  id: string,
  disbursementId: string,
  input: ReverseOutboundLoanDisbursementInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(
      `/outbound-loans/${encodeURIComponent(id)}/disbursements/${encodeURIComponent(disbursementId)}/reverse`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    ),
    "冲销放款记录失败，请核对账户状态与本人密码后重试"
  );
}

export async function createOutboundLoanBackfill(
  input: CreateOutboundLoanBackfillInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch("/outbound-loans/backfills", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "补录已出借提交失败，请核对内容后重试"
  );
}

export async function confirmOutboundLoanBackfill(
  id: string,
  input: ConfirmOutboundLoanBackfillInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/backfills/${encodeURIComponent(id)}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "补录已出借复核确认失败，请刷新后重试"
  );
}

export async function returnOutboundLoanBackfill(
  id: string,
  input: ReturnOutboundLoanBackfillInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/backfills/${encodeURIComponent(id)}/return`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "退回补录已出借单失败，请刷新后重试"
  );
}

export async function withdrawOutboundLoanBackfill(
  id: string,
  input: WithdrawOutboundLoanBackfillInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/backfills/${encodeURIComponent(id)}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "撤回补录已出借单失败，请刷新后重试"
  );
}

export async function saveOutboundLoanBackfillDraft(
  id: string,
  input: SaveOutboundLoanBackfillDraftInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/backfills/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "保存补录已出借草稿失败，请核对内容后重试"
  );
}

export async function resubmitOutboundLoanBackfill(
  id: string,
  input: ResubmitOutboundLoanBackfillInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/backfills/${encodeURIComponent(id)}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "修改重提补录已出借失败，请核对内容后重试"
  );
}

export async function cancelOutboundLoanBackfill(
  id: string,
  input: CancelOutboundLoanBackfillInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/backfills/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "作废放弃补录已出借单失败，请刷新后重试"
  );
}

export async function reverseOutboundLoanBackfill(
  id: string,
  input: ReverseOutboundLoanBackfillInput
): Promise<OutboundLoanRecord> {
  return parseJson<OutboundLoanRecord>(
    await apiFetch(`/outbound-loans/backfills/${encodeURIComponent(id)}/reverse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "冲销补录已出借失败，请核对账户状态与本人密码后重试"
  );
}

// =============================================================================
// 2. Outbound Loan Repayments (`/outbound-loan-repayments/*`)
// =============================================================================

export async function fetchOutboundLoanRepaymentOptions(): Promise<OutboundLoanRepaymentOptionsResponse> {
  return parseJson<OutboundLoanRepaymentOptionsResponse>(
    await apiFetch("/outbound-loan-repayments/options", { cache: "no-store" }),
    "收回本金表单选项读取失败，请刷新后重试"
  );
}

export async function fetchOutboundLoanBorrowerRepaymentPreview(
  query: BorrowerRepaymentPreviewQuery
): Promise<OutboundLoanBorrowerPreviewResponse> {
  const params = new URLSearchParams();
  params.set("counterpartyKey", query.counterpartyKey);
  if (query.amountYuan?.trim()) params.set("amountYuan", query.amountYuan.trim());
  if (query.excludeRepaymentId?.trim()) {
    params.set("excludeRepaymentId", query.excludeRepaymentId.trim());
  }
  return parseJson<OutboundLoanBorrowerPreviewResponse>(
    await apiFetch(`/outbound-loan-repayments/borrower-preview?${params.toString()}`),
    "借款人滚动抵扣预览读取失败，请稍后重试"
  );
}

export async function fetchOutboundLoanRepaymentDetail(
  id: string
): Promise<OutboundLoanRepaymentRecord> {
  return parseJson<OutboundLoanRepaymentRecord>(
    await apiFetch(`/outbound-loan-repayments/${encodeURIComponent(id)}`, { cache: "no-store" }),
    "收回本金详情读取失败，请刷新后重试"
  );
}

export async function uploadOutboundLoanRepaymentEvidenceFile(
  file: File,
  idempotencyKey: string
): Promise<OutboundLoanPrivateFile> {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJson<OutboundLoanPrivateFile>(
    await apiFetch("/outbound-loan-repayments/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "收回本金凭证上传失败，请重新选择文件"
  );
}

export async function createOutboundLoanRepayment(
  input: CreateOutboundLoanRepaymentInput
): Promise<OutboundLoanRepaymentRecord> {
  return parseJson<OutboundLoanRepaymentRecord>(
    await apiFetch("/outbound-loan-repayments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "登记收回出借本金失败，请核对内容后重试"
  );
}

export async function confirmOutboundLoanRepayment(
  id: string,
  input: ConfirmOutboundLoanRepaymentInput
): Promise<OutboundLoanRepaymentRecord> {
  return parseJson<OutboundLoanRepaymentRecord>(
    await apiFetch(`/outbound-loan-repayments/${encodeURIComponent(id)}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "收回本金复核确认失败，请刷新后重试"
  );
}

export async function returnOutboundLoanRepayment(
  id: string,
  input: ReturnOutboundLoanRepaymentInput
): Promise<OutboundLoanRepaymentRecord> {
  return parseJson<OutboundLoanRepaymentRecord>(
    await apiFetch(`/outbound-loan-repayments/${encodeURIComponent(id)}/return`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "退回收回本金单据失败，请刷新后重试"
  );
}

export async function withdrawOutboundLoanRepayment(
  id: string,
  input: WithdrawOutboundLoanRepaymentInput
): Promise<OutboundLoanRepaymentRecord> {
  return parseJson<OutboundLoanRepaymentRecord>(
    await apiFetch(`/outbound-loan-repayments/${encodeURIComponent(id)}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "撤回收回本金单据失败，请刷新后重试"
  );
}

export async function saveOutboundLoanRepaymentDraft(
  id: string,
  input: SaveOutboundLoanRepaymentDraftInput
): Promise<OutboundLoanRepaymentRecord> {
  return parseJson<OutboundLoanRepaymentRecord>(
    await apiFetch(`/outbound-loan-repayments/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "保存收回本金草稿失败，请核对内容后重试"
  );
}

export async function resubmitOutboundLoanRepayment(
  id: string,
  input: ResubmitOutboundLoanRepaymentInput
): Promise<OutboundLoanRepaymentRecord> {
  return parseJson<OutboundLoanRepaymentRecord>(
    await apiFetch(`/outbound-loan-repayments/${encodeURIComponent(id)}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "修改重提收回本金失败，请核对内容后重试"
  );
}

export async function cancelOutboundLoanRepayment(
  id: string,
  input: CancelOutboundLoanRepaymentInput
): Promise<OutboundLoanRepaymentRecord> {
  return parseJson<OutboundLoanRepaymentRecord>(
    await apiFetch(`/outbound-loan-repayments/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "作废放弃收回本金单据失败，请刷新后重试"
  );
}

export async function reverseOutboundLoanRepayment(
  id: string,
  input: ReverseOutboundLoanRepaymentInput
): Promise<OutboundLoanRepaymentRecord> {
  return parseJson<OutboundLoanRepaymentRecord>(
    await apiFetch(`/outbound-loan-repayments/${encodeURIComponent(id)}/reverse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "冲销收回本金失败，请核对账户状态与本人密码后重试"
  );
}

// =============================================================================
// 3. Outbound Loan Write-Offs (`/outbound-loan-write-offs/*`)
// =============================================================================

export async function fetchOutboundLoanWriteOffOptions(): Promise<OutboundLoanWriteOffOptionsResponse> {
  return parseJson<OutboundLoanWriteOffOptionsResponse>(
    await apiFetch("/outbound-loan-write-offs/options", { cache: "no-store" }),
    "坏账核销可核销出借来源读取失败，请刷新后重试"
  );
}

export async function fetchOutboundLoanWriteOffs(
  query?: ListOutboundLoanWriteOffsQuery
): Promise<OutboundLoanWriteOffListResponse> {
  const params = new URLSearchParams();
  if (query?.status) params.set("status", query.status);
  if (query?.outboundLoanId?.trim()) params.set("outboundLoanId", query.outboundLoanId.trim());
  if (query?.counterpartyKey?.trim()) params.set("counterpartyKey", query.counterpartyKey.trim());
  if (query?.projectId?.trim()) params.set("projectId", query.projectId.trim());
  if (query?.keyword?.trim()) params.set("keyword", query.keyword.trim());
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJson<OutboundLoanWriteOffListResponse>(
    await apiFetch(`/outbound-loan-write-offs${suffix}`),
    "坏账核销记录读取失败，请刷新后重试"
  );
}

export async function fetchOutboundLoanWriteOffDetail(
  id: string
): Promise<OutboundLoanWriteOffRecord> {
  return parseJson<OutboundLoanWriteOffRecord>(
    await apiFetch(`/outbound-loan-write-offs/${encodeURIComponent(id)}`, { cache: "no-store" }),
    "坏账核销详情读取失败，请刷新后重试"
  );
}

export async function uploadOutboundLoanWriteOffEvidenceFile(
  file: File,
  idempotencyKey: string
): Promise<OutboundLoanPrivateFile> {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJson<OutboundLoanPrivateFile>(
    await apiFetch("/outbound-loan-write-offs/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "坏账核销佐证附件上传失败，请重新选择文件"
  );
}

export async function createOutboundLoanWriteOff(
  input: CreateOutboundLoanWriteOffInput
): Promise<OutboundLoanWriteOffRecord> {
  return parseJson<OutboundLoanWriteOffRecord>(
    await apiFetch("/outbound-loan-write-offs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "发起坏账核销申请失败，请核对内容后重试"
  );
}

export async function actOutboundLoanWriteOffApproval(
  id: string,
  input: ActOutboundLoanWriteOffInput
): Promise<OutboundLoanWriteOffRecord> {
  return parseJson<OutboundLoanWriteOffRecord>(
    await apiFetch(`/outbound-loan-write-offs/${encodeURIComponent(id)}/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "坏账核销审批动作执行失败，请刷新后重试"
  );
}

export async function updateOutboundLoanWriteOffDraft(
  id: string,
  input: UpdateOutboundLoanWriteOffDraftInput
): Promise<OutboundLoanWriteOffRecord> {
  return parseJson<OutboundLoanWriteOffRecord>(
    await apiFetch(`/outbound-loan-write-offs/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "保存坏账核销草稿失败，请核对内容后重试"
  );
}

export async function resubmitOutboundLoanWriteOff(
  id: string,
  input: ResubmitOutboundLoanWriteOffInput = {}
): Promise<OutboundLoanWriteOffRecord> {
  return parseJson<OutboundLoanWriteOffRecord>(
    await apiFetch(`/outbound-loan-write-offs/${encodeURIComponent(id)}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "重新提交坏账核销审批失败，请核对内容后重试"
  );
}

export async function abandonOutboundLoanWriteOff(
  id: string,
  input: AbandonOutboundLoanWriteOffInput = {}
): Promise<OutboundLoanWriteOffRecord> {
  return parseJson<OutboundLoanWriteOffRecord>(
    await apiFetch(`/outbound-loan-write-offs/${encodeURIComponent(id)}/abandon`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "放弃坏账核销草稿失败，请刷新后重试"
  );
}

// =============================================================================
// 4. Loan Bilateral Offsets (`/loan-bilateral-offsets/*`)
// =============================================================================

export async function fetchLoanBilateralOffsetOptions(): Promise<LoanBilateralOffsetOptionsResponse> {
  return parseJson<LoanBilateralOffsetOptionsResponse>(
    await apiFetch("/loan-bilateral-offsets/options", { cache: "no-store" }),
    "双向显式互抵候选对象读取失败，请刷新后重试"
  );
}

export async function fetchLoanBilateralOffsetDetail(
  id: string
): Promise<LoanBilateralOffsetDetail> {
  return parseJson<LoanBilateralOffsetDetail>(
    await apiFetch(`/loan-bilateral-offsets/${encodeURIComponent(id)}`, { cache: "no-store" }),
    "双向显式互抵详情读取失败，请刷新后重试"
  );
}

export async function uploadLoanBilateralOffsetEvidenceFile(
  file: File,
  idempotencyKey: string
): Promise<OutboundLoanPrivateFile> {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJson<OutboundLoanPrivateFile>(
    await apiFetch("/loan-bilateral-offsets/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "双向互抵确认单上传失败，请重新选择文件"
  );
}

export async function createLoanBilateralOffset(
  input: CreateLoanBilateralOffsetInput
): Promise<LoanBilateralOffsetDetail> {
  return parseJson<LoanBilateralOffsetDetail>(
    await apiFetch("/loan-bilateral-offsets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "提交双向显式互抵失败，请核对内容后重试"
  );
}

export async function confirmLoanBilateralOffset(
  id: string,
  input: ConfirmLoanBilateralOffsetInput
): Promise<LoanBilateralOffsetDetail> {
  return parseJson<LoanBilateralOffsetDetail>(
    await apiFetch(`/loan-bilateral-offsets/${encodeURIComponent(id)}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "双向显式互抵复核确认失败，请核对本人密码后重试"
  );
}

export async function returnLoanBilateralOffset(
  id: string,
  input: ReturnLoanBilateralOffsetInput
): Promise<LoanBilateralOffsetRecord> {
  return parseJson<LoanBilateralOffsetRecord>(
    await apiFetch(`/loan-bilateral-offsets/${encodeURIComponent(id)}/return`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "退回双向显式互抵单据失败，请刷新后重试"
  );
}

export async function withdrawLoanBilateralOffset(
  id: string,
  input: WithdrawLoanBilateralOffsetInput
): Promise<LoanBilateralOffsetRecord> {
  return parseJson<LoanBilateralOffsetRecord>(
    await apiFetch(`/loan-bilateral-offsets/${encodeURIComponent(id)}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "撤回双向显式互抵单据失败，请刷新后重试"
  );
}

export async function saveLoanBilateralOffsetDraft(
  id: string,
  input: SaveLoanBilateralOffsetDraftInput
): Promise<LoanBilateralOffsetRecord> {
  return parseJson<LoanBilateralOffsetRecord>(
    await apiFetch(`/loan-bilateral-offsets/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "保存双向显式互抵草稿失败，请核对内容后重试"
  );
}

export async function resubmitLoanBilateralOffset(
  id: string,
  input: ResubmitLoanBilateralOffsetInput
): Promise<LoanBilateralOffsetRecord> {
  return parseJson<LoanBilateralOffsetRecord>(
    await apiFetch(`/loan-bilateral-offsets/${encodeURIComponent(id)}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "修改重提双向显式互抵失败，请核对内容后重试"
  );
}

export async function cancelLoanBilateralOffset(
  id: string,
  input: CancelLoanBilateralOffsetInput
): Promise<LoanBilateralOffsetRecord> {
  return parseJson<LoanBilateralOffsetRecord>(
    await apiFetch(`/loan-bilateral-offsets/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "作废放弃双向显式互抵单据失败，请刷新后重试"
  );
}

export async function reverseLoanBilateralOffset(
  id: string,
  input: ReverseLoanBilateralOffsetInput
): Promise<LoanBilateralOffsetDetail> {
  return parseJson<LoanBilateralOffsetDetail>(
    await apiFetch(`/loan-bilateral-offsets/${encodeURIComponent(id)}/reverse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "冲销双向显式互抵失败，请核对本人密码与双边占用状态后重试"
  );
}

// =============================================================================
// 5. Unified Loan Ledger (`/loan-ledgers/*`)
// =============================================================================

export async function fetchLoanLedgerSummary(): Promise<LoanLedgerSummaryResponse> {
  return parseJson<LoanLedgerSummaryResponse>(
    await apiFetch("/loan-ledgers/summary", { cache: "no-store" }),
    "统一借款总台账汇总读取失败，请刷新后重试"
  );
}

export async function fetchLoanLedgerOutbound(
  query: LoanLedgerOutboundQuery & { view: "by_loan" }
): Promise<LoanLedgerOutboundByLoanResponse>;
export async function fetchLoanLedgerOutbound(
  query?: LoanLedgerOutboundQuery & { view?: "by_borrower" }
): Promise<LoanLedgerOutboundByBorrowerResponse>;
export async function fetchLoanLedgerOutbound(
  query?: LoanLedgerOutboundQuery
): Promise<LoanLedgerOutboundResponse>;
export async function fetchLoanLedgerOutbound(
  query?: LoanLedgerOutboundQuery
): Promise<LoanLedgerOutboundResponse> {
  const params = new URLSearchParams();
  if (query?.view) params.set("view", query.view);
  if (query?.keyword?.trim()) params.set("keyword", query.keyword.trim());
  if (query?.overdueOnly !== undefined) {
    params.set("overdueOnly", query.overdueOnly ? "true" : "false");
  }
  if (query?.onlyOutstanding !== undefined) {
    params.set("onlyOutstanding", query.onlyOutstanding ? "true" : "false");
  }
  if (query?.entryMode) params.set("entryMode", query.entryMode);
  if (query?.status) params.set("status", query.status);
  if (query?.counterpartyKey?.trim()) params.set("counterpartyKey", query.counterpartyKey.trim());
  if (query?.projectId?.trim()) params.set("projectId", query.projectId.trim());
  if (query?.includeReversed !== undefined) {
    params.set("includeReversed", query.includeReversed ? "true" : "false");
  }
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJson<LoanLedgerOutboundResponse>(
    await apiFetch(`/loan-ledgers/outbound${suffix}`, { cache: "no-store" }),
    "对外出借台账读取失败，请刷新后重试"
  );
}

export async function fetchLoanLedgerEmployeeLoans(
  query?: LoanLedgerEmployeeLoansQuery
): Promise<LoanLedgerEmployeeLoansResponse> {
  const params = new URLSearchParams();
  if (query?.keyword?.trim()) params.set("keyword", query.keyword.trim());
  if (query?.onlyOutstanding !== undefined) {
    params.set("onlyOutstanding", query.onlyOutstanding ? "true" : "false");
  }
  if (query?.projectId?.trim()) params.set("projectId", query.projectId.trim());
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJson<LoanLedgerEmployeeLoansResponse>(
    await apiFetch(`/loan-ledgers/employee-loans${suffix}`, { cache: "no-store" }),
    "员工暂支台账读取失败，请刷新后重试"
  );
}

export async function fetchLoanLedgerInbound(
  query?: LoanLedgerInboundQuery
): Promise<LoanLedgerInboundResponse> {
  const params = new URLSearchParams();
  if (query?.keyword?.trim()) params.set("keyword", query.keyword.trim());
  if (query?.onlyOutstanding !== undefined) {
    params.set("onlyOutstanding", query.onlyOutstanding ? "true" : "false");
  }
  if (query?.contributorKey?.trim()) params.set("contributorKey", query.contributorKey.trim());
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJson<LoanLedgerInboundResponse>(
    await apiFetch(`/loan-ledgers/inbound${suffix}`, { cache: "no-store" }),
    "外部垫资借入台账读取失败，请刷新后重试"
  );
}

export async function fetchLoanLedgerCompanyTransfers(
  query?: LoanLedgerCompanyTransfersQuery
): Promise<LoanLedgerCompanyTransfersResponse> {
  const params = new URLSearchParams();
  if (query?.keyword?.trim()) params.set("keyword", query.keyword.trim());
  if (query?.kind) params.set("kind", query.kind);
  if (query?.onlyOutstanding !== undefined) {
    params.set("onlyOutstanding", query.onlyOutstanding ? "true" : "false");
  }
  if (query?.companyId?.trim()) params.set("companyId", query.companyId.trim());
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJson<LoanLedgerCompanyTransfersResponse>(
    await apiFetch(`/loan-ledgers/company-transfers${suffix}`, { cache: "no-store" }),
    "公司内部互转借款台账读取失败，请刷新后重试"
  );
}
