import type {
  BusinessEntrySceneDefinition,
  ContractApprovalWithdrawalContextReadModel,
  DetailActionReadModel,
  DraftLedgerView,
  LifecycleLedgerPageMeta,
  LifecycleLedgerViewCount,
  ProjectContractingMode
} from "@jiangkong/shared-domain";
import type { SettlementLineDraftPayload } from "./settlement-drafts.api";
import type { ContractDetailResponse as ContractDetailReadModel } from "./contract-detail.api";
import type {
  PaymentLifecycleDetailReadModel,
  PaymentReviewApprovalContext
} from "./payment-core.api";
import type { ProjectExpenseApprovalLifecycleDetailReadModel } from "./project-expense.api";

export interface ProjectActionCapabilityReadModel {
  projectId?: string;
  availableActions: string[];
  definition?: BusinessEntrySceneDefinition;
}

export interface CreatePrivateFileDownloadTicketPayload {
  confirmationPassword?: string;
  downloadReason?: string;
  accessMode?: "download" | "preview";
}

export type ContractTakeoverLevel = "A" | "B" | "C" | "NONE";

export type ContractLifecycleStatus =
  | "signed_not_started"
  | "in_progress"
  | "suspended"
  | "completed"
  | "terminated"
  | "disputed";

export type ContractTakeoverStatus =
  | "draft"
  | "pending_finance"
  | "pending_review"
  | "confirmed"
  | "needs_supplement"
  | "voided";

export type ContractTakeoverCentsValue = string;
export type ContractTakeoverEvidencePurpose =
  | "historical_contract_scan"
  | "historical_settlement_ledger"
  | "historical_payment_voucher"
  | "other";

export interface ContractTakeoverEvidenceFileReadModel {
  recordId: string;
  fileId: string;
  fileName: string;
  purpose: ContractTakeoverEvidencePurpose;
  purposeLabel: string;
  mimeType: string;
  sizeBytes: number;
  uploadedByName: string;
  uploadedAt: string;
  canDownload: boolean;
  disabledReason: string | null;
}

export interface ContractTakeoverEvidenceChecklistItemReadModel {
  purpose: ContractTakeoverEvidencePurpose;
  purposeLabel: string;
  required: boolean;
  uploaded: boolean;
  statusLabel: string;
  riskText: string;
}

export interface ContractTakeoverCorrectionReadModel {
  id: string;
  correctionType: string;
  correctionTypeLabel: string;
  status: "submitted" | "confirmed" | "rejected";
  statusLabel: string;
  targetCompanyEntityId: string | null;
  reason: string;
  beforeSummary: string;
  afterSummary: string;
  responsibleUserName: string;
  createdByName: string;
  submittedByName: string;
  submittedAt: string;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  attachmentFileId: string;
  attachmentFileName: string;
  createdAt: string;
}

export type ContractTakeoverPerformanceStatus =
  | "not_started"
  | "performing"
  | "suspended"
  | "completed"
  | "terminated";

export interface ContractTakeoverContractSideReadModel {
  revision: number;
  financeBasisRevision: number;
  signedAt: string;
  historicalSettledCents: string;
  zeroSettlementDeclared: boolean;
  performanceStatus: ContractTakeoverPerformanceStatus;
  settlementEvidenceSummary: string | null;
  settlementEvidenceFileIds: string[];
  paymentTerms: {
    originalText: string;
    stages: HistoricalTakeoverDirectPaymentStagePayload[];
  };
  contractFacts: {
    contractNo: string;
    contractName: string;
    contractTypeKey: string;
    counterparty: string;
    counterpartyVersionId?: string;
    signingPartyVersionId?: string;
    originalAmountCents: string;
    settlementCutoffDate?: string;
    zeroSettlementDeclared: boolean;
    zeroSettlementBasis?: string;
  };
  confirmedRevision: number | null;
  confirmedByUserName: string | null;
  confirmedAt: string | null;
  updatedAt: string;
}

export interface ContractTakeoverHistoricalPaymentReadModel {
  id: string;
  rowKey: string;
  sequenceNo: number;
  amountCents: string;
  paidAt: string;
  payerName: string | null;
  payeeName: string | null;
  bankReference: string | null;
  paymentMethod: string | null;
  note: string | null;
  status: string;
  voucherFileIds: string[];
  allocations: Array<{
    id: string;
    allocationType: string;
    amountCents: string;
    allocationOrder: number;
  }>;
}

export interface ContractTakeoverBalanceReadModel {
  id: string;
  balanceType: "historical_advance" | "abnormal_overpay";
  openingCents: string;
  balanceCents: string;
  revision: number;
  entries: Array<{
    id: string;
    entryKind: string;
    amountCents: string;
    settlementId: string | null;
    historicalPaymentId: string | null;
    correctionId: string | null;
    reversesEntryId: string | null;
    createdAt: string;
  }>;
}

export interface ContractTakeoverFinanceSideReadModel {
  revision: number;
  basedOnContractRevision: number;
  basedOnFinanceBasisRevision: number;
  zeroPaymentDeclared: boolean;
  excessTreatment: "historical_advance" | "abnormal_overpay" | null;
  excessReason: string | null;
  excessEvidenceFileIds: string[];
  payments: ContractTakeoverHistoricalPaymentReadModel[];
  balances: ContractTakeoverBalanceReadModel[];
  confirmedRevision: number | null;
  confirmedContractRevision: number | null;
  confirmedFinanceBasisRevision: number | null;
  confirmedByUserName: string | null;
  confirmedAt: string | null;
  updatedAt: string;
}

export type ContractTakeoverCorrectionScope =
  | "historical_settlement"
  | "historical_payment"
  | "historical_advance"
  | "abnormal_overpay";

export type ContractTakeoverCorrectionOperation =
  | "correction"
  | "reclassification"
  | "reversal";

export interface ContractTakeoverAppliedCorrectionReadModel {
  id: string;
  schemaVersion: 2;
  correctionScope: ContractTakeoverCorrectionScope;
  correctionOperation: ContractTakeoverCorrectionOperation;
  status: "draft" | "submitted" | "applied" | "rejected";
  targetRevision: number;
  targetBalanceRevision: number | null;
  before: unknown;
  delta: unknown;
  after: unknown;
  reason: string;
  responsibleUserName: string;
  submittedByName: string;
  submittedAt: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  attachmentFileId: string;
  attachmentFileName: string;
  targetHistoricalPaymentId: string | null;
  targetAllocationId: string | null;
  targetBalanceEntryId: string | null;
}

export interface HistoricalCompanyEntityCandidateReadModel {
  id: string;
  name: string;
  unifiedSocialCreditCode: string | null;
  dataStatus: "complete" | "legacy_incomplete";
  isActive: boolean;
}

export interface ContractTakeoverPostConfirmationVerificationReadModel {
  statusLabel: string;
  summaryText: string;
  newSettlementCount: number;
  paymentRequestCount: number;
  paymentExecutionCount: number;
  financeRecordCount: number;
}

export type ContractInvoiceType = "vat_general" | "vat_special";
export type ContractTaxMode = "single_rate" | "multiple_rate";
export type ContractTaxFactSource =
  | "contract_document"
  | "supplement_evidence"
  | "business_finance_confirmation";

export interface HistoricalPricingItemReadModel {
  billKey: string;
  billName: string;
  rowKey: string;
  itemCode: string | null;
  itemName: string;
  specification: string | null;
  unit: string;
  estimatedQuantity: string | null;
  taxInclusiveUnitPrice: string | null;
  taxRatePercent: string | null;
  pricingFactStatus: string;
  isProvisional: boolean;
  settlementBasis: string | null;
}

export interface ContractTakeoverReadModel {
  id: string;
  batchNo: string | null;
  importRowNo: number | null;
  contractNo: string;
  contractName: string;
  /** Compatibility aliases used by lifecycle-ledger and batch previews. */
  code?: string;
  name?: string;
  counterparty: string;
  companyEntityId: string | null;
  companyEntityName: string | null;
  contractTypeKey?: string | null;
  amountCents: ContractTakeoverCentsValue;
  paymentTermsOriginalText: string;
  paymentStages?: HistoricalTakeoverDirectPaymentStageReadModel[];
  invoiceType: ContractInvoiceType | null;
  taxMode: ContractTaxMode;
  defaultTaxRatePercent: string | null;
  taxFactStatus: string;
  taxFactSource: ContractTaxFactSource | null;
  taxFactExplanation: string | null;
  taxFactMissingFields: string[];
  pricingItems: HistoricalPricingItemReadModel[];
  relationship: "inside" | "outside" | "upward";
  relationshipLabel: string;
  frameworkNoTotal: boolean;
  historicalFactStatus: "confirmed" | "pending_verification";
  historicalFactStatusLabel: string;
  historicalPaidTotalCents: ContractTakeoverCentsValue;
  historicalOverpaidCents: ContractTakeoverCentsValue;
  historicalOverpaymentKind:
    | "none"
    | "unsettled_advance"
    | "pending_verification";
  historicalOverpaymentLabel: string;
  historicalReceiptsCents: ContractTakeoverCentsValue;
  historicalOverReceivedCents: ContractTakeoverCentsValue;
  historicalOverReceivedPendingVerification: boolean;
  takeoverLevel: ContractTakeoverLevel;
  suggestedTakeoverLevel: ContractTakeoverLevel | null;
  takeoverLevelAdjustmentReason: string | null;
  levelRiskText: string;
  paymentBlockingHint: string;
  evidenceGapSummary: string;
  takeoverStatus: ContractTakeoverStatus;
  lifecycleStatus: ContractLifecycleStatus;
  signedAt: string;
  historicalSettledCents: ContractTakeoverCentsValue;
  historicalApprovalPendingPaymentCents: ContractTakeoverCentsValue;
  historicalApprovedPendingPaymentCents: ContractTakeoverCentsValue;
  historicalPaidCents: ContractTakeoverCentsValue;
  historicalProxyPaidCents: ContractTakeoverCentsValue;
  historicalAdvancePaidCents: ContractTakeoverCentsValue;
  historicalAdvanceDeductedCents: ContractTakeoverCentsValue;
  historicalRetentionWithheldCents: ContractTakeoverCentsValue;
  historicalRetentionReleasedCents: ContractTakeoverCentsValue;
  otherConfirmedOccupancyCents: ContractTakeoverCentsValue;
  balanceSourceSummary: string | null;
  evidenceSummary: string | null;
  takeoverCutoffDate: string | null;
  responsibleUserId: string | null;
  responsibleUserName: string | null;
  reviewComment: string | null;
  acceptanceConclusion: string | null;
  submittedAt: string | null;
  confirmedAt: string | null;
  historicalBalanceConfirmedAt: string | null;
  changeBaselineConfirmed: boolean;
  originalBaseAmountCents: ContractTakeoverCentsValue | null;
  preTakeoverPositiveIncreaseCents: ContractTakeoverCentsValue | null;
  evidenceChecklist: ContractTakeoverEvidenceChecklistItemReadModel[];
  evidenceFiles: ContractTakeoverEvidenceFileReadModel[];
  corrections: ContractTakeoverCorrectionReadModel[];
  contractSide: ContractTakeoverContractSideReadModel | null;
  financeSide: ContractTakeoverFinanceSideReadModel | null;
  appliedCorrections: ContractTakeoverAppliedCorrectionReadModel[];
  postConfirmationVerification: ContractTakeoverPostConfirmationVerificationReadModel;
  lifecycleKind?: "pristine_draft" | "approval_draft" | "formal_record";
  lifecycleBlockers?: string[];
  availableActions?: DetailActionReadModel[];
  createdAt: string;
  updatedAt: string;
}

export type ContractTakeoverHandoverDuty = "contract" | "finance" | "supervisor";

export interface ContractTakeoverHandoverAssignmentReadModel {
  duty: ContractTakeoverHandoverDuty;
  dutyLabel: string;
  userId: string;
  userName: string | null;
  roleKeys: string[];
}

export interface ContractTakeoverHandoverHistoryReadModel {
  revision: number;
  action: "handover_register" | "handover_reassign";
  actionLabel: string;
  reason: string | null;
  actorUserId: string;
  actorUserName: string | null;
  createdAt: string;
  assignments: ContractTakeoverHandoverAssignmentReadModel[];
}

export interface ContractTakeoverHandoverReadModel {
  projectId: string;
  takeoverId: string;
  contractId: string;
  takeoverStatus: ContractTakeoverStatus;
  takeoverLevel: ContractTakeoverLevel;
  takeoverLevelLabel: string;
  requiresHandover: boolean;
  registered: boolean;
  revision: number | null;
  assignments: ContractTakeoverHandoverAssignmentReadModel[];
  history: ContractTakeoverHandoverHistoryReadModel[];
  actorDuty: ContractTakeoverHandoverDuty | null;
}

export interface SaveContractTakeoverHandoverPayload {
  contractUserId: string;
  financeUserId: string;
  supervisorUserId: string;
  reason?: string;
  idempotencyKey?: string;
}

export interface AbandonContractTakeoverPayload {
  expectedUpdatedAt: string;
  action: "delete_pristine_draft" | "abandon_application";
  reason?: string;
}

export interface AbandonContractTakeoverReadModel {
  takeoverId: string;
  status: "abandoned";
  action?: "delete_pristine_draft" | "abandon_application";
  abandonedAt?: string;
  idempotent: boolean;
}

export interface ContractTakeoverBatchAbandonmentRowReadModel {
  id: string;
  importRowNo: number | null;
  updatedAt: string;
  action: "delete_pristine_draft" | "abandon_application";
  eligible: boolean;
  blockers: string[];
  contractNo: string;
  contractName: string;
}

export interface ContractTakeoverBatchAbandonmentPreviewReadModel {
  batchId: string;
  batchNo: string;
  previewHash: string;
  total: number;
  eligible: number;
  blocked: number;
  rows: ContractTakeoverBatchAbandonmentRowReadModel[];
}

export interface ApplyContractTakeoverBatchAbandonmentPayload {
  previewHash: string;
  reason: string;
}

export interface ApplyContractTakeoverBatchAbandonmentReadModel {
  batchId: string;
  abandonedCount: number;
  previewHash: string;
}

export interface HistoricalTakeoverDirectPaymentStageReadModel {
  id: string;
  name: string;
  ratioBps: number | null;
  fixedAmountCents: ContractTakeoverCentsValue | null;
  dueDays: number;
  requiresInvoice: boolean;
  allowsEarlyPayment: boolean;
  allowsInstallments: boolean;
}

export interface HistoricalTakeoverDirectPaymentStagePayload {
  name: string;
  ratioBps?: number;
  fixedAmountCents?: string;
  dueDays: number;
  requiresInvoice: boolean;
  allowsEarlyPayment: boolean;
  allowsInstallments: boolean;
}

export interface HistoricalPricingItemPayload {
  billKey: string;
  billName: string;
  rowKey: string;
  itemCode?: string;
  itemName: string;
  specification?: string;
  unit: string;
  estimatedQuantity?: string;
  taxInclusiveUnitPrice?: string;
  taxRatePercentOverride?: string;
  isProvisional?: boolean;
  settlementBasis?: string;
}

export interface CreateContractTakeoverPayload {
  code: string;
  name: string;
  counterparty: string;
  contractTypeKey?: string;
  companyEntityId?: string;
  companyEntityName?: string;
  invoiceType?: ContractInvoiceType;
  taxMode?: ContractTaxMode;
  defaultTaxRatePercent?: string;
  taxFactSource?: ContractTaxFactSource;
  taxFactExplanation?: string;
  taxFactEvidenceFileId?: string;
  pricingItems?: HistoricalPricingItemPayload[];
  amountCents?: string;
  signedAt: string;
  relationship?: "inside" | "outside" | "upward";
  frameworkNoTotal?: boolean;
  takeoverLevel?: ContractTakeoverLevel;
  lifecycleStatus: ContractLifecycleStatus;
  paymentTermsOriginalText?: string;
  paymentStages?: HistoricalTakeoverDirectPaymentStagePayload[];
  historicalSettledCents?: string;
  historicalApprovalPendingPaymentCents?: string;
  historicalApprovedPendingPaymentCents?: string;
  historicalPaidCents?: string;
  historicalProxyPaidCents?: string;
  historicalAdvancePaidCents?: string;
  historicalAdvanceDeductedCents?: string;
  historicalRetentionWithheldCents?: string;
  historicalRetentionReleasedCents?: string;
  otherConfirmedOccupancyCents?: string;
  balanceSourceSummary?: string;
  evidenceSummary?: string;
  takeoverCutoffDate?: string;
  responsibleUserId?: string;
  takeoverLevelAdjustmentReason?: string;
  reviewComment?: string;
  acceptanceConclusion?: string;
}

export interface PrecheckContractTakeoverImportRowPayload extends Record<string, unknown> {
  rowNo?: number;
}

export interface PrecheckContractTakeoverImportPayload {
  rows: PrecheckContractTakeoverImportRowPayload[];
  batchNo?: string;
  takeoverCutoffDate?: string;
  responsibleUserId?: string;
  reviewComment?: string;
  acceptanceConclusion?: string;
}

export type ContractTakeoverImportBatchReviewStatus =
  | "under_review"
  | "accepted"
  | "limited_accepted"
  | "disputed";

export interface ReviewContractTakeoverImportBatchPayload {
  status: ContractTakeoverImportBatchReviewStatus;
  reviewComment: string;
  acceptanceConclusion: string;
}

export interface ContractTakeoverImportBatchReadModel {
  id: string;
  batchNo: string;
  status: string;
  statusLabel: string;
  riskText: string;
  takeoverCutoffDate: string;
  responsibleUserId: string;
  responsibleUserName: string | null;
  reviewComment: string;
  acceptanceConclusion: string;
  totalRows: number;
  readyRows: number;
  blockedRows: number;
  warningRows: number;
  createdCount: number;
  skippedCount: number;
}

export interface ContractTakeoverImportPrecheckIssueReadModel {
  rowNo: number;
  field: string;
  level: "error" | "warning";
  message: string;
}

export interface ContractTakeoverImportPrecheckRowReadModel {
  rowNo: number;
  code: string;
  name: string;
  counterparty: string;
  amountCents: string | null;
  takeoverLevel: string;
  lifecycleStatus: string;
  evidenceChecklist: string;
  issueSummary: string;
  status: "ready" | "blocked";
  issues: ContractTakeoverImportPrecheckIssueReadModel[];
}

export interface ContractTakeoverImportPrecheckReadModel {
  projectId: string;
  totalRows: number;
  readyRows: number;
  blockedRows: number;
  warningRows: number;
  existingCodes: string[];
  duplicatedCodes: string[];
  rows: ContractTakeoverImportPrecheckRowReadModel[];
}

export interface ContractTakeoverExcelIssueReadModel {
  sheet: string;
  row: number;
  column: string;
  message: string;
}

export interface ContractTakeoverExcelPreviewReadModel
  extends ContractTakeoverImportPrecheckReadModel {
  fileId: string;
  fileSha256: string;
  importFingerprint: string;
  errors: ContractTakeoverExcelIssueReadModel[];
}

export interface ApplyContractTakeoverExcelPayload {
  fileId: string;
  fileSha256: string;
  importFingerprint: string;
  takeoverCutoffDate: string;
  responsibleUserId: string;
  reviewComment: string;
  acceptanceConclusion: string;
}

export interface ContractTakeoverImportDraftReadModel {
  projectId: string;
  batch: ContractTakeoverImportBatchReadModel;
  createdCount: number;
  skippedCount: number;
  createdRows: number[];
  created: ContractTakeoverReadModel[];
}

export interface ReturnContractTakeoverForSupplementPayload {
  reason: string;
}

export interface AttachContractTakeoverEvidencePayload {
  fileId: string;
  purpose: ContractTakeoverEvidencePurpose;
}

export interface AttachHistoricalPaymentVoucherPayload {
  fileId: string;
}

export interface SubmitContractTakeoverCompanyEntityCorrectionPayload {
  targetCompanyEntityId: string;
  reason: string;
  responsibleUserId: string;
  attachmentFileId: string;
  currentPassword: string;
}

export interface ReviewContractTakeoverCompanyEntityCorrectionPayload {
  decision: "approve" | "reject";
  comment?: string;
  currentPassword: string;
}

export interface CreateSettlementPayload {
  contractVersionId: string;
  settlementTemplateVersionId: string;
  code: string;
  periodLabel: string;
  amountCents?: string;
  isFinal?: boolean;
  settlementLines?: SettlementLineDraftPayload[];
}

export interface CreateSettlementReadModel {
  id: string;
  code: string;
}

export interface CreatePaymentRequestPayload {
  sourceType?:
    | "settlement"
    | "signed_settlement"
    | "contract_advance"
    | "contract_due"
    | "affiliate_settlement_fact"
    | "affiliate_direct_payment";
  paymentSubjectType?: "our_company" | "affiliate";
  settlementId?: string;
  signedSettlementId?: string;
  contractVersionId?: string;
  affiliateContractFactId?: string;
  affiliateSettlementFactId?: string;
  paymentTermsVersionId?: string;
  expectedAgreementFingerprint?: string;
  paymentTermsStageId?: string;
  paymentMatter?: string;
  amountCalculationExplanation?: string;
  code: string;
  requestedAmountCents: string;
}

export interface CreatePaymentRequestReadModel {
  id: string;
  code: string;
}

export interface ReviewPaymentApprovalPayload {
  decision: PaymentApprovalReviewActionDecision;
  approvedAmountCents?: string;
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
  expectedPaymentUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

export type PaymentApprovalReviewActionDecision =
  | "approve"
  | "reject"
  | "return_to_applicant"
  | "return_to_previous";

export interface PaymentApprovalReviewActionContext
  extends PaymentReviewApprovalContext {
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  operationId: number;
  paymentId: string;
  decision: PaymentApprovalReviewActionDecision;
  requiresSelfReviewConfirmation: boolean;
  approvedAmountCents?: string;
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
}

export interface PreparePaymentApprovalReviewActionInput
  extends PaymentApprovalReviewActionContext {
  isCurrent: (context: PaymentApprovalReviewActionContext) => boolean;
}

export type PreparePaymentApprovalReviewActionResult =
  | {
      status: "ready";
      context: PaymentApprovalReviewActionContext;
      preflight: PaymentLifecycleDetailReadModel;
    }
  | {
      status: "stale";
      context: PaymentApprovalReviewActionContext;
    };

export interface ExecutePaymentApprovalReviewActionInput {
  decision: PaymentApprovalReviewActionDecision;
  capture: (
    decision: PaymentApprovalReviewActionDecision
  ) => PaymentApprovalReviewActionContext | null;
  preflight: (
    context: PaymentApprovalReviewActionContext
  ) => Promise<PreparePaymentApprovalReviewActionResult>;
  current: (
    context: PaymentApprovalReviewActionContext,
    prepared: PreparePaymentApprovalReviewActionResult
  ) => boolean;
  complete: (
    context: PaymentApprovalReviewActionContext,
    response: unknown
  ) => void | Promise<void>;
  fail: (
    context: PaymentApprovalReviewActionContext,
    error: unknown
  ) => void | Promise<void>;
  finish: (context: PaymentApprovalReviewActionContext) => void;
}

export type ExecutePaymentApprovalReviewActionResult =
  | { status: "not_started" }
  | {
      status: "stale";
      context: PaymentApprovalReviewActionContext;
    }
  | {
      status: "completed";
      context: PaymentApprovalReviewActionContext;
      response: unknown;
    }
  | {
      status: "failed";
      context: PaymentApprovalReviewActionContext;
    };

export interface ReviewContractApprovalPayload {
  expectedParallelApprovalEpoch?: string;
  decision: "approve" | "reject" | "return_to_previous";
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
  ownerContractRiskConfirmed?: boolean;
  expectedOwnerContractRisk?: ContractApprovalOwnerRiskSnapshot;
  expectedContractUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

export interface ContractReviewApprovalCoordinates {
  expectedParallelApprovalEpoch?: string;
  expectedContractUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

export type ContractApprovalReviewActionDecision =
  | "approve"
  | "reject"
  | "return_to_previous";

export type ContractApprovalOwnerRiskSnapshot = Readonly<
  NonNullable<ContractDetailReadModel["ownerContractRisk"]>
>;

export interface ContractApprovalReviewActionContext
  extends ContractReviewApprovalCoordinates {
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  operationId: number;
  routeContractId: string;
  contractId: string;
  contractVersionId: string;
  decision: ContractApprovalReviewActionDecision;
  comment?: string;
  requiresSelfReviewConfirmation: boolean;
  selfReviewReason?: string;
  confirmationPassword?: string;
  ownerContractRisk: ContractApprovalOwnerRiskSnapshot | null;
  ownerContractRiskConfirmed: boolean;
}

export interface PrepareContractApprovalReviewActionInput
  extends ContractApprovalReviewActionContext {
  isCurrent: (context: ContractApprovalReviewActionContext) => boolean;
}

export type ContractApprovalReviewPreflightReadModel = ContractDetailReadModel & {
  reviewApprovalContext?: ContractReviewApprovalCoordinates | null;
};

export type PrepareContractApprovalReviewActionResult =
  | {
      status: "ready";
      context: ContractApprovalReviewActionContext;
      preflight: ContractApprovalReviewPreflightReadModel;
    }
  | {
      status: "stale";
      context: ContractApprovalReviewActionContext;
    };

export interface ExecuteContractApprovalReviewActionInput {
  decision: ContractApprovalReviewActionDecision;
  capture: (
    decision: ContractApprovalReviewActionDecision
  ) => ContractApprovalReviewActionContext | null;
  preflight: (
    context: ContractApprovalReviewActionContext
  ) => Promise<PrepareContractApprovalReviewActionResult>;
  current: (
    context: ContractApprovalReviewActionContext,
    prepared: PrepareContractApprovalReviewActionResult
  ) => boolean;
  stale: (
    context: ContractApprovalReviewActionContext
  ) => void | Promise<void>;
  complete: (
    context: ContractApprovalReviewActionContext,
    response: unknown
  ) => void | Promise<void>;
  fail: (
    context: ContractApprovalReviewActionContext,
    error: unknown
  ) => void | Promise<void>;
  finish: (context: ContractApprovalReviewActionContext) => void;
}

export type ExecuteContractApprovalReviewActionResult =
  | { status: "not_started" }
  | {
      status: "stale";
      context: ContractApprovalReviewActionContext;
    }
  | {
      status: "completed";
      context: ContractApprovalReviewActionContext;
      response: unknown;
    }
  | {
      status: "failed";
      context: ContractApprovalReviewActionContext;
      error: unknown;
    };

export type ContractApprovalWithdrawalCoordinates =
  ContractApprovalWithdrawalContextReadModel;

export interface ContractApprovalWithdrawalActionContext
  extends ContractApprovalWithdrawalCoordinates {
  action: "withdraw";
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  operationId: number;
  routeContractId: string;
  contractId: string;
  contractVersionId: string;
}

export interface PrepareContractApprovalWithdrawalActionInput
  extends ContractApprovalWithdrawalActionContext {
  isCurrent: (
    context: ContractApprovalWithdrawalActionContext
  ) => boolean;
}

export type ContractApprovalWithdrawalPreflightReadModel =
  ContractDetailReadModel;

export type PrepareContractApprovalWithdrawalActionResult =
  | {
      status: "ready";
      context: ContractApprovalWithdrawalActionContext;
      preflight: ContractApprovalWithdrawalPreflightReadModel;
    }
  | {
      status: "stale";
      context: ContractApprovalWithdrawalActionContext;
    };

export interface ExecuteContractApprovalWithdrawalActionInput {
  action: "withdraw";
  capture: (
    action: "withdraw"
  ) => ContractApprovalWithdrawalActionContext | null;
  preflight: (
    context: ContractApprovalWithdrawalActionContext
  ) => Promise<PrepareContractApprovalWithdrawalActionResult>;
  current: (
    context: ContractApprovalWithdrawalActionContext,
    prepared: PrepareContractApprovalWithdrawalActionResult
  ) => boolean;
  stale: (
    context: ContractApprovalWithdrawalActionContext
  ) => void | Promise<void>;
  complete: (
    context: ContractApprovalWithdrawalActionContext,
    response: unknown
  ) => void | Promise<void>;
  fail: (
    context: ContractApprovalWithdrawalActionContext,
    error: unknown
  ) => void | Promise<void>;
  finish: (context: ContractApprovalWithdrawalActionContext) => void;
}

export type ExecuteContractApprovalWithdrawalActionResult =
  | { status: "not_started" }
  | {
      status: "stale";
      context: ContractApprovalWithdrawalActionContext;
    }
  | {
      status: "completed";
      context: ContractApprovalWithdrawalActionContext;
      response: unknown;
    }
  | {
      status: "failed";
      context: ContractApprovalWithdrawalActionContext;
      error: unknown;
    };

export interface ContractNumberRuleReadModel {
  id: string;
  name: string;
  pattern: string;
  companyEntityId: string | null;
  projectId: string | null;
  contractTypeKey: string | null;
  nextSequence: number;
  sequenceWidth: number;
  isActive: boolean;
}

export interface AssignSettlementApprovalPayload {
  toUserId: string;
}

export interface RecordPaymentExecutionPayload {
  bankReceiptReference?:string;
  directorProxyReason?: string;
  amountCents: string;
  paidAt: string;
  voucherFileId: string;
  confirmationPassword: string;
  expectedPaymentUpdatedAt: string;
  idempotencyKey: string;
}

export interface RecordPaymentExecutionWithUploadInput<TContext> {
  bankReceiptReference?:string;
  directorProxyReason?: string;
  amountCents: string;
  paidAt: string;
  confirmationPassword: string;
  expectedPaymentUpdatedAt: string;
  idempotencyKey: string;
  file: Blob;
  fileName: string;
  context: TContext;
  isCurrent: (context: TContext) => boolean;
}

export interface PaymentExecutionRecordSubmission {
  bankReceiptReference?:string;
  directorProxyReason?: string;
  paymentId: string;
  amountCents: string;
  paidAt: string;
  confirmationPassword: string;
  expectedPaymentUpdatedAt: string;
  idempotencyKey: string;
  file: Blob;
  fileName: string;
  isCurrent: () => boolean;
}

export interface PaymentExecutionRecordAttemptState {
  submission: PaymentExecutionRecordSubmission | null;
  confirmationPasswordRejected: boolean;
  preflightVerified: boolean;
  preflightPromise: Promise<PaymentLifecycleDetailReadModel> | null;
  uploadedFileId: string | null;
  uploadPromise: Promise<PrivateFileReadModel> | null;
  requestPromise: Promise<unknown> | null;
}

export interface RecordPaymentFinancePayload {
  amountCents: string;
  occurredAt: string;
  confirmationPassword: string;
}

export interface RecordPaymentPdfArchivePayload {
  fileId: string;
  templateKey?: string;
  departmentScope?: string;
}

export interface GeneratePaymentPdfArchivePayload {
  templateKey?: string;
  departmentScope?: string;
}

export interface UploadContractArchiveFilePayload {
  fileId: string;
}

export interface ConfirmContractArchivePayload {
  archiveFileId: string;
  confirmationPassword: string;
}

export interface UploadSettlementArchiveFilePayload {
  fileId: string;
}

export interface ConfirmSettlementArchivePayload {
  archiveFileId: string;
  confirmationPassword: string;
}

export interface PrivateFileReadModel {
  id: string;
  bucket: string;
  objectKey: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedByUserId: string;
  createdAt: string;
}

export interface PrivateFileDownloadTicketReadModel {
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  expiresAt: string;
  downloadUrl: string;
}

export type LedgerTone = "default" | "primary" | "warning" | "danger" | "success";

export type PendingHandlerMode = "single" | "any" | "all";

export interface PendingHandlerReadModelFields {
  currentHandlerNames?: string[];
  currentHandlerMode?: PendingHandlerMode;
  currentHandlerSubtitle?: string | null;
}

export interface ContractLedgerListReadModel {
  rows: Array<{
    contractRelationshipLabel?: string;
    id: string;
    contractId?: string;
    contractVersionId?: string;
    originalSignedNumber?: string | null;
    originalSignedNumberState?: "available" | "unavailable";
    contractNo: string;
    name: string;
    project: string;
    signingParty?: string;
    counterparty: string;
    initiatorName?: string;
    amount: string;
    amountYuan?: string | null;
    occurredAt?: string;
    version: string;
    currentNode: string;
    currentHandlerNames?: string[];
    currentHandlerMode?: PendingHandlerMode;
    currentHandlerSubtitle?: string | null;
    nodeTone: LedgerTone;
    ownerDepartment: string;
    pendingOwner: string;
    stalledFor: string;
    returnReason: string;
    nextAction: string;
    createdAt?: string;
    updatedAt: string;
    paymentTermsVersion?: string;
  }>;
  summary: {
    total: number;
    inApproval: number;
    pendingSeal: number;
    pendingArchive: number;
    effective: number;
  };
}

export interface SettlementLedgerListReadModel {
  rows: Array<{
    contractRelationshipLabel?: string;
    id: string;
    settlementNo: string;
    contractNo: string;
    contractName?: string;
    counterparty?: string;
    initiatorName?: string;
    project: string;
    period: string;
    amount: string;
    paymentTermsVersion: string;
    currentNode: string;
    currentHandlerNames?: string[];
    currentHandlerMode?: PendingHandlerMode;
    currentHandlerSubtitle?: string | null;
    nodeTone: LedgerTone;
    ownerDepartment: string;
    pendingOwner: string;
    stalledFor: string;
    returnReason: string;
    nextAction: string;
    createdAt?: string;
    updatedAt: string;
  }>;
  summary: {
    total: number;
    inApproval: number;
    pendingArchive: number;
    effective: number;
    payable: number;
  };
}

export interface PaymentLedgerListReadModel {
  rows: Array<{
    contractRelationshipLabel?: string;
    id: string;
    paymentNo: string;
    contractNo: string;
    contractName?: string;
    paymentMatter?: string;
    initiatorName?: string;
    settlementNo: string;
    project: string;
    requestedAmount: string;
    approvalStatus: string;
    approvalTone: LedgerTone;
    paymentStatus: string;
    paymentTone: LedgerTone;
    currentNode: string;
    currentHandlerNames?: string[];
    currentHandlerMode?: PendingHandlerMode;
    currentHandlerSubtitle?: string | null;
    ownerDepartment: string;
    pendingOwner: string;
    stalledFor: string;
    returnReason: string;
    nextAction: string;
    createdAt?: string;
    updatedAt: string;
    paymentPlanId?: string | null;
    paymentPlanCode?: string | null;
    paymentPlanTitle?: string | null;
    plannedFundAccountLabel?: string | null;
    plannedPayerAccountNameSnapshot?: string | null;
  }>;
  summary: {
    total: number;
    pendingApproval: number;
    orSign: number;
    pendingPayment: number;
    paid: number;
  };
}

export interface AuditLogListReadModel {
  rows: Array<{
    id: string;
    occurredAt: string;
    actor: string;
    action: string;
    actionTone: LedgerTone;
    businessType: string;
    businessTypeKey?: string;
    businessId?: string;
    businessTarget: string;
    ipAddress: string;
    deviceLabel?: string;
    resultRisk: string;
    riskTone: LedgerTone;
    summary?: string;
    trace: string;
  }>;
  summary: {
    total: number;
    login: number;
    approval: number;
    file: number;
    security: number;
  };
}

export interface FileDownloadAuditListReadModel {
  rows: Array<{
    id: string;
    occurredAt: string;
    actor: string;
    action: string;
    actionKind: "ticket" | "download" | "other";
    fileName: string;
    businessType: string;
    businessTypeKey?: string;
    businessId?: string;
    businessTarget: string;
    downloadReason: string;
    ipAddress: string;
    deviceLabel?: string;
    summary?: string;
    auditNote: string;
  }>;
  summary: {
    total: number;
    ticket: number;
    downloaded: number;
    missingReason: number;
  };
}

export interface ArchiveListReadModel {
  rows: Array<{
    contractRelationshipLabel?: string;
    id: string;
    documentNo: string;
    fileId: string;
    documentType: string;
    businessRef: string;
    project: string;
    fileSource: string;
    fileSizeBytes: number;
    canDownload: boolean;
    disabledReason: string | null;
    archiveStatus: string;
    statusTone: Exclude<LedgerTone, "danger">;
    uploadDepartment: string;
    confirmedBy: string;
    lastAction: string;
  }>;
  summary: {
    total: number;
    contractArchives: number;
    settlementArchives: number;
    paymentFiles: number;
    pending: number;
  };
}

export interface ProjectOptionReadModel {
  id: string;
  code: string;
  name: string;
  contractingMode?: ProjectContractingMode;
}

export interface ProjectRosterRowReadModel {
  projectId: string;
  projectCode: string;
  projectName: string;
  userId: string;
  name: string;
  phone: string;
  positionNames: string[];
  globalPositionNames: string[];
  projectPositionNames: string[];
  needsReconciliation?: boolean;
  legacySource?: "user_position";
  legacyPositionKeys?: string[];
  legacyPositionNames?: string[];
}

export interface CreateProjectPayload {
  code: string;
  name: string;
  definitionVersion?: number;
}

export interface UpdateProjectPayload {
  name: string;
}

export interface ProjectAffiliateMappingReportReadModel {
  generatedAt: string;
  rows: Array<{
    projectId: string;
    projectCode: string;
    projectName: string;
    status: "ready" | "missing" | "conflict";
    affiliateName: string | null;
    affiliateCreditCode: string | null;
    businessPartyVersionId: string | null;
    effectiveFrom: string | null;
    currentAssignmentIds: string[];
  }>;
  summary: { ready: number; missing: number; conflict: number };
}

export interface AssignProjectAffiliatePayload {
  businessPartyVersionId: string;
  effectiveFrom: string;
  changeReason: string;
}

export interface OperatingProjectionAggregateReadModel {
  companyTransferBalances?:Array<{companyId:string;companyName:string;projectId:string|null;projectName?:string;cashChangeCents:string;inTransitCents:string;receivableCents:string;payableCents:string;legacyReceivableCents?:string;legacyPayableCents?:string}>;
  scope: { label: string; projectCount: number };
  asOf: { businessDate: string; readAt: string; retroactiveFactCount: number };
  integrity: { statusLabel: string; moneyComplete: boolean; notices: string[] };
  commitments: {
    contractCommitmentCents: string | null;
    contractCommitmentYuan?: string | null;
    knownContractCommitmentYuan?: string;
    unknownContractCommitmentCount?: number;
  };
  relationshipTotals?: Array<{
    relationship: string;
    label: string;
    contractCommitmentCents: string | null;
    contractCommitmentYuan?: string | null;
    knownContractCommitmentYuan?: string;
    unknownContractCommitmentCount?: number;
    confirmedCostCents: string | null;
    confirmedCostYuan?: string | null;
    receivableCents: string | null;
    receivableYuan?: string | null;
    payableCents: string | null;
    interSubjectBalanceCents: string;
    interSubjectReceivableCents: string;
    interSubjectPayableCents: string;
  }>;
  operating: {
    confirmedIncomeCents: string;
    confirmedIncomeYuan?: string;
    nonOperatingIncomeCents?: string;
    nonOperatingIncomeYuan?: string;
    confirmedCostCents: string | null;
    confirmedCostYuan?: string | null;
    internalReceivableCents?: string | null;
    internalReceivableYuan?: string | null;
    receivableCents: string | null;
    receivableYuan?: string | null;
    payableCents: string | null;
  };
  costAttribution?: {
    byBearingCompany: Array<{
      kind: string;
      id: string;
      name: string | null;
      costCents: string | null;
      costYuan?: string | null;
    }>;
    unattributedCostCents: string | null;
    unattributedCostYuan?: string | null;
    publicCashCostCents: string | null;
    needsReview?: true;
  };
  actualFunds: {
    constructionEnterpriseFundsCents: string;
    companyProjectFundsCents: string;
    netProjectCashPositionCents: string;
    nonNegativeUsableCashStartCents: string;
    confirmedProjectInflowsCents: string;
    confirmedProjectOutflowsCents: string;
    historicalOpeningPaidCents?: string;
    cumulativePaidCents?: string;
    constructionEnterprisePaidCents?: string;
    projectExternalPaidCents?: string;
    companyAdvanceForProjectCents: string;
    companyReturnableToProjectCents: string;
    interSubjectBalanceCents: string;
  };
  restrictions: {
    estimatedClearingExpenseCents: string;
    necessaryExpenseReserveCents: string;
    projectDisputedFundsCents: string;
    constructionEnterpriseFrozenFundsCents: string;
    openPendingReconciliationGrossCents: string | null;
    openCoveredReconciliationCents: string | null;
    openUncoveredReconciliationCents: string | null;
    continuedWithheldRetainedCents: string | null;
    temporaryProfitDistributionCents: string;
    relationshipCompletenessLabel: string;
  };
  profitAndLoss: {
    currentOperatingProfitCents: string | null;
    currentOperatingProfitYuan?: string | null;
    estimatedClearingExpenseCents: string;
    currentEstimatedProfitCents: string | null;
    currentEstimatedProfitYuan?: string | null;
    finalConfirmedProfitCents: string | null;
    finalConfirmable: boolean;
  };
  distribution: {
    cashCeilingCents: string | null;
    projectedProfitCeilingCents: string | null;
    currentDistributableProfitCents: string | null;
  };
  evidence: Record<
    "A" | "B" | "C",
    {
      factCount: number;
      amountCents: string | null;
      amountYuan?: string | null;
      knownSubtotalYuan?: string;
      unknownCount?: number;
    }
  > & {
    gapFactCount: number;
    gapAmountCents: string;
  };
  sources: Array<{
    sourceTypeLabel: string;
    factCount: number;
    impactCount: number;
    signedImpactCents: string;
  }>;
}

export interface ProjectConstructionEnterprisePaidSummaryReadModel {
  paidCents: string;
  downstreamCents: string;
  remittanceCents: string;
  overpaidCents: string;
  externalPaymentMetric?: "project_external_payment";
}

export interface ProjectConstructionEnterprisePaidPendingCorrectionReadModel {
  originalFactId: string;
  reversalFactId: string;
  replacementFactId: string;
  amountCents: string;
  occurredAt: string;
  counterpartyName: string;
  companyEntityId?: string | null;
  affiliateCompanyContractId?: string | null;
  evidenceReference?: string | null;
  recordedByUserId: string;
}

export interface ProjectConstructionEnterprisePaidEntryReadModel {
  id: string;
  entryKind?: "original" | "correction" | "reversal";
  sourceType: "project_affiliate_payment_fact" | "project_upstream_fund_fact";
  kind: "downstream_payment" | "affiliate_remittance_to_company";
  counterpartyName: string;
  occurredAt: string;
  amountCents: string;
  direction: "increase" | "decrease";
  settlementLedgerId: string | null;
  paymentKind: string | null;
  companyEntityId?: string | null;
  affiliateCompanyContractId?: string | null;
  evidenceReference?: string | null;
  overpaidCents: string;
  correctable?: boolean;
  hasConfirmedReversal?: boolean;
  pendingCorrection?: ProjectConstructionEnterprisePaidPendingCorrectionReadModel | null;
}

export interface ProjectContractDrilldownRowReadModel {
  contractKey: string;
  contractCode: string;
  contractName: string;
  contractKindLabel: "下游合同" | "表内合同" | "表外合同" | "对上合同" | "合同";
  settledCents: string | null;
  paidCents: string;
  unpaidCents: string | null;
  approvalPendingRequestCents: string;
  approvedPendingPaymentCents: string;
  counterpartyName?: string;
  signingParty?: string | null;
  contractRelationship?: "inside" | "outside" | "upward" | "unclassified";
  isInternalUpward?: boolean;
  amountNature?: "fixed" | "uncapped";
  contractAmountYuan?: string | null;
  sourceMode?: "historical_takeover" | "system" | "post_sign_record";
  historicalAdvanceBalanceCents?: string;
  historicalDirectCostCents?: string;
  detailPath?: string;
}

export interface ProjectOperatingOverviewReadModel {
  contractingMode?: ProjectContractingMode;
  constructionEnterprise?: {
    assignmentId: string;
    businessPartyId: string;
    businessPartyVersionId: string;
    name: string;
    creditCode: string | null;
    effectiveFrom: string;
    lockedAt: string | null;
    isLocked: boolean;
  } | null;
  generalContractorCompany?: {
    companyEntityId: string;
    companyEntityVersionId: string;
    name: string;
    creditCode: string | null;
    effectiveFrom: string;
    lockedAt: string | null;
    isLocked: boolean;
  } | null;
  ownerBalance?: { settlementYuan: string; receivedYuan: string; outstandingYuan: string; advanceYuan: string } | null;
  constructionEnterprisePaid?: ProjectConstructionEnterprisePaidSummaryReadModel;
  contractDrilldown?: ProjectContractDrilldownRowReadModel[];
  project: ProjectOptionReadModel;
  cash: {
    actualReceiptsCents: string | null;
    legacyReceiptsCents: string | null;
    affiliateRemittanceCents: string | null;
    supplierRefundsCents: string | null;
    availableFundsCents: string | null;
    actualPaidCents: string;
    historicalOpeningPaidCents?: string | null;
    approvalPendingOccupancyCents: string | null;
    approvedPendingPaymentCents: string | null;
    financeRecordedOutflowCents: string | null;
  };
  business: {
    effectiveContractAmountCents: string | null;
    effectiveContractAmountYuan?: string | null;
    knownEffectiveContractAmountYuan?: string;
    unknownContractCount?: number;
    upwardContractAmountYuan?: string | null;
    upwardKnownContractAmountYuan?: string;
    upwardUnknownContractCount?: number;
    effectiveSettlementAmountCents: string | null;
    payableSettlementAmountCents: string | null;
    operatingIncomeCents: string | null;
    operatingIncomeYuan?: string | null;
    nonOperatingIncomeCents?: string | null;
    nonOperatingIncomeYuan?: string | null;
    affiliateDownstreamPaymentCents: string | null;
    /** OPS-12：施工企业直接付下游 + 转我方；与 projectExternalPaidCents 成对定义，禁止相加。 */
    constructionEnterprisePaidCents?: string;
    /** OPS-12：项目整体对外支付 = 施工企业直接付下游 + 我方直接付下游；不含内部转款与扣费。 */
    projectExternalPaidCents?: string;
    operatingCostCents: string | null;
    operatingCostYuan?: string | null;
    grossProfitCents: string | null;
    grossProfitYuan?: string | null;
  };
  upstreamFunds: {
    ownerPaymentCents: string | null;
    affiliateRemittanceCents: string | null;
    affiliateDeductionCents: string | null;
    unreconciledReceiptDifferenceCents: string | null;
    writtenCount: number;
    oralCount: number;
  };
  counts: {
    contracts: number;
    settlements: number;
    payments: number;
  };
  dataGaps: string[];
  operatingProjection: OperatingProjectionAggregateReadModel;
  canExportOperatingProjection: boolean;
}

export type ProjectUpstreamFundFactType =
  | "owner_payment_to_affiliate"
  | "affiliate_remittance_to_company"
  | "owner_payment_to_company"
  | "affiliate_deduction"
  | "unreconciled_receipt_difference";
export type ProjectUpstreamFundBasisType = "written" | "oral";

export interface ProjectUpstreamFundFactReadModel {
  id: string;
  projectId: string;
  factType: ProjectUpstreamFundFactType;
  factTypeLabel: string;
  entryKind: "original" | "correction" | "reversal" | "reclassification";
  adjustsFactId: string | null;
  effectDirection: "increase" | "decrease";
  occurredAt: string;
  amountCents: string;
  signedAmountCents: string;
  cashEffectCents: string;
  counterpartyName: string;
  basisType: ProjectUpstreamFundBasisType;
  deductionCategory: "management_fee" | "tax" | "deposit" | "insurance" | "other" | null;
  upstreamSettlementId: string | null;
  companyEntityId: string | null;
  affiliateCompanyContractId: string | null;
  affiliateSettlementFactId: string | null;
  invoiceRecordId: string | null;
  payableAmountCents: string | null;
  actualPaymentAmountCents: string | null;
  companyUnpaidAmountCents: string | null;
  companyDifferenceAmountCents: string | null;
  affiliateNameSnapshot: string;
  description: string | null;
  evidenceFileId: string | null;
  evidenceReference?: string | null;
  fundOpeningTreatment?: "post_opening_add" | "included_in_opening" | null;
  fundAnchorAsOfDate?: string | null;
  fundAccountId?: string | null;
  fundRegistrationId?: string | null;
  fundSourceBatchId?: string | null;
  fundBalanceSkippedReason?: string | null;
  status: "pending_confirm" | "confirmed" | "pending_reconciliation";
  recordedByUserId: string;
  recordedByRoleKey: "finance_staff" | "finance_accountant" | "finance_director" | "comprehensive_director";
  confirmedByUserId: string | null;
  confirmedAt: string | null;
  confirmationSignatureVersionId: string | null;
  createdAt: string;
}

export interface ProjectUpstreamFundFactPageReadModel {
  items: ProjectUpstreamFundFactReadModel[];
  page: {
    pageSize: number;
    readAt: string;
    nextCursor: string | null;
  };
}

export interface RecordProjectUpstreamFundFactPayload {
  confirmedReceipt?: boolean;
  confirmationPassword?: string;
  bankObservationReference?:string;
  factType: ProjectUpstreamFundFactType;
  basisType: ProjectUpstreamFundBasisType;
  occurredAt: string;
  amountCents: string;
  counterpartyName: string;
  deductionCategory?: "management_fee" | "tax" | "deposit" | "insurance" | "other";
  upstreamSettlementId?: string;
  companyEntityId?: string;
  affiliateCompanyContractId?: string;
  affiliateSettlementFactId?: string;
  invoiceRecordId?: string;
  evidenceFileId?: string;
  evidenceReference?: string;
  fundOpeningTreatment?: "post_opening_add" | "included_in_opening";
  skipFundBalanceOnCrossCorrection?: boolean;
  fundBalanceSkippedReason?: string;
  idempotencyKey: string;
  entryKind?: "original" | "correction" | "reversal" | "reclassification";
  adjustsFactId?: string;
  effectDirection?: "increase" | "decrease";
  description?: string;
}

export interface ConfirmProjectUpstreamFundFactPayload {
  confirmationPassword: string;
  confirmationActionId: string;
}

export interface ProjectAffiliatePaymentRequestOptionReadModel {
  id: string;
  code: string;
  sourceType: "settlement" | "contract_advance" | "contract_due";
  status: string;
  contractId: string;
  contractVersionId: string;
  settlementId: string | null;
  requestedAmountCents: string;
  approvedAmountCents: string;
  paidAmountCents: string;
  remainingAmountCents: string;
}

export interface ProjectUpstreamFundReferenceOptionsReadModel {
  affiliatePaymentRequests?: ProjectAffiliatePaymentRequestOptionReadModel[];
  projectId: string;
  affiliateCompanyContracts: Array<{
    id: string;
    contractReference: string;
    contractName: string;
    companyEntityId: string;
    companyEntityNameSnapshot: string;
  }>;
  affiliateSettlements: Array<{
    id: string;
    ledgerId: string;
    affiliateCompanyContractId: string;
    periodLabel: string;
    counterpartyName: string;
    effectDirection: "increase" | "decrease";
    amountCents: string;
  }>;
  invoices: Array<{
    id: string;
    invoiceCode: string | null;
    invoiceNumber: string | null;
    externalIdentifier: string | null;
    issueDate: string;
    sellerName: string;
    buyerName: string;
    totalAmountCents: string;
  }>;
  upstreamSettlements: Array<{
    id: string;
    periodLabel: string;
    approvingPartyName: string;
    approvedAmountCents: string;
    settledAt: string;
  }>;
}

export type ProjectAffiliateBusinessFactType = "contract" | "settlement" | "payment";
export type ProjectAffiliateBasisType = "written" | "oral";
export type ProjectAffiliateEntryKind = "original" | "correction" | "reversal";
export type ProjectAffiliateFactAction =
  | "confirm"
  | "void"
  | "supplement_evidence"
  | "record_correction"
  | "record_reversal";

export interface ProjectAffiliateBusinessEvidenceReadModel {
  id: string;
  projectId: string;
  businessType: ProjectAffiliateBusinessFactType;
  businessFactId: string;
  fileId: string;
  documentVersion: number;
  fileContentSha256Snapshot: string;
  description: string;
  recordedByUserId: string;
  recordedByRoleKey: string;
  createdAt: string;
}

export interface ProjectAffiliateFactReadModelBase {
  id: string;
  ledgerId: string;
  projectId: string;
  entryKind: ProjectAffiliateEntryKind;
  adjustsFactId: string | null;
  effectDirection: "increase" | "decrease";
  counterpartyName: string;
  affiliateAssignmentId: string;
  affiliateBusinessPartyVersionId: string;
  affiliateNameSnapshot: string;
  basisType: ProjectAffiliateBasisType;
  description: string | null;
  evidenceFileId: string | null;
  status: "pending_confirm" | "confirmed" | "voided";
  recordedByUserId: string;
  recordedByRoleKey: string;
  confirmedByUserId: string | null;
  confirmedAt: string | null;
  confirmationSignatureVersionId: string | null;
  createdAt: string;
  availableActions: ProjectAffiliateFactAction[];
  supplementalEvidence: ProjectAffiliateBusinessEvidenceReadModel[];
}

export type ProjectAffiliateContractType =
  | "material_purchase"
  | "equipment_rental"
  | "labor_subcontract"
  | "professional_subcontract"
  | "other"
  | "general_settlement"
  | "general_direct_payment";

export interface ProjectAffiliateContractFactReadModel
  extends ProjectAffiliateFactReadModelBase {
  contractType: ProjectAffiliateContractType;
  externalContractReference: string;
  signedAt: string;
  amountNature: "fixed" | "uncapped";
  amountCents: string | null;
  advanceAllowed: boolean;
  advanceLimitCents: string | null;
  advanceTermsSummary: string | null;
  voidedAt?: string | null;
  voidedByUserId?: string | null;
  voidReason?: string | null;
}

export interface VoidProjectAffiliateContractFactPayload {
  confirmationPassword: string;
  voidReason: string;
}

export interface ProjectAffiliateSettlementFactReadModel
  extends ProjectAffiliateFactReadModelBase {
  contractLedgerId: string;
  affiliateCompanyContractId: string | null;
  settledAt: string;
  periodLabel: string;
  amountCents: string;
}

export type ProjectAffiliatePaymentKind =
  | "normal"
  | "advance"
  | "direct_contract";

export interface ProjectAffiliatePaymentFactReadModel
  extends ProjectAffiliateFactReadModelBase {
  contractLedgerId: string;
  settlementLedgerId: string | null;
  paymentRequestId: string | null;
  paymentRequestCode: string | null;
  paidAt: string;
  amountCents: string;
  paymentKind: ProjectAffiliatePaymentKind;
  externalPaymentReference: string | null;
  paymentSubjectType: "affiliate";
  companyCashExecutionAllowed: false;
}

export interface ProjectAffiliateBusinessFactsReadModel {
  availableActions: Array<"record_contract" | "record_settlement" | "record_payment">;
  contracts: ProjectAffiliateContractFactReadModel[];
  settlements: ProjectAffiliateSettlementFactReadModel[];
  payments: ProjectAffiliatePaymentFactReadModel[];
}

export interface RecordProjectAffiliateContractFactPayload {
  counterpartyVersionId?: string;
  contractType: ProjectAffiliateContractType;
  externalContractReference: string;
  counterpartyName: string;
  signedAt: string;
  amountNature: "fixed" | "uncapped";
  amountCents?: string;
  basisType: ProjectAffiliateBasisType;
  evidenceFileId?: string;
  advanceAllowed: boolean;
  advanceLimitCents?: string;
  advanceTermsSummary?: string;
  idempotencyKey: string;
  entryKind?: ProjectAffiliateEntryKind;
  adjustsFactId?: string;
  effectDirection?: "increase" | "decrease";
  description?: string;
  counterpartyContactName?: string;
  counterpartyContactPhone?: string;
  confirmImmediately?: boolean;
  confirmationPassword?: string;
  selfConfirmReason?: string;
  confirmationActionId?: string;
}

export interface RecordProjectAffiliateSettlementFactPayload {
  contractLedgerId: string;
  affiliateCompanyContractId?: string;
  counterpartyName: string;
  settledAt: string;
  periodLabel: string;
  amountCents: string;
  basisType: ProjectAffiliateBasisType;
  evidenceFileId?: string;
  idempotencyKey: string;
  entryKind?: ProjectAffiliateEntryKind;
  adjustsFactId?: string;
  effectDirection?: "increase" | "decrease";
  description?: string;
}

export interface RecordProjectAffiliatePaymentFactPayload {
  contractLedgerId: string;
  settlementLedgerId?: string;
  paymentRequestId?: string;
  counterpartyName: string;
  paidAt: string;
  amountCents: string;
  paymentKind: ProjectAffiliatePaymentKind;
  externalPaymentReference?: string;
  basisType: ProjectAffiliateBasisType;
  evidenceFileId?: string;
  idempotencyKey: string;
  entryKind?: ProjectAffiliateEntryKind;
  adjustsFactId?: string;
  effectDirection?: "increase" | "decrease";
  description?: string;
}

export interface ConfirmProjectAffiliateBusinessFactPayload {
  confirmationPassword: string;
  confirmationActionId: string;
  selfConfirmReason?: string;
}

export type ProjectAffiliateCompanyContractType =
  | "material_purchase"
  | "equipment_rental"
  | "labor_subcontract"
  | "professional_subcontract"
  | "other";

export interface ProjectAffiliateCompanyContractReadModel {
  id: string;
  projectId: string;
  contractType?: ProjectAffiliateCompanyContractType | string | null;
  contractReference: string;
  contractName: string;
  signedAt: string;
  amountNature?: "fixed" | "uncapped" | "unconfirmed";
  amountCents?: string | null;
  rightsObligationsSummary: string;
  affiliateAssignmentId: string;
  affiliateBusinessPartyVersionId: string;
  affiliateNameSnapshot: string;
  affiliateCreditCodeSnapshot: string | null;
  companyEntityId: string;
  companyEntityVersionId: string;
  companyEntityNameSnapshot: string;
  companyEntityCreditCodeSnapshot: string;
  companyEntityRegisteredAddressSnapshot: string | null;
  fileId: string;
  documentVersion: number;
  fileContentSha256Snapshot: string;
  status: "pending_confirm" | "confirmed";
  recordedByUserId: string;
  recordedByRoleKey: "contract_staff";
  confirmedByUserId: string | null;
  confirmedAt: string | null;
  confirmationSignatureVersionId: string | null;
  agreementScope: "affiliate_to_our_company";
  ownerContractReplacementAllowed: false;
  ownerReceiptCreated: false;
  companyApprovalCreated: false;
  companySealCreated: false;
  companyPaymentWorkflowCreated: false;
  affiliateRemittanceRequiresContractSettlement: false;
  availableActions: Array<"confirm">;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectAffiliateCompanyContractsReadModel {
  availableActions: Array<"record_affiliate_company_contract">;
  contracts: ProjectAffiliateCompanyContractReadModel[];
}

export interface RecordProjectAffiliateCompanyContractPayload {
  contractType?: ProjectAffiliateCompanyContractType;
  contractReference: string;
  contractName: string;
  signedAt: string;
  amountNature?: "fixed" | "uncapped" | "unconfirmed";
  amountCents?: string | null;
  rightsObligationsSummary: string;
  companyEntityId: string;
  fileId: string;
  idempotencyKey: string;
}

export interface RecordProjectAffiliateCompanyContractWithUploadInput<TContext> {
  form: {
    contractType?: ProjectAffiliateCompanyContractType | string;
    contractReference: string;
    contractName: string;
    signedAt: string;
    amountNature?: "fixed" | "uncapped" | "unconfirmed";
  amountCents?: string | null;
  rightsObligationsSummary: string;
    companyEntityId: string;
  };
  files: Array<{
    raw?: Blob & { name?: string };
  }>;
  idempotencyKey: string;
  context: TContext;
  isCurrent: (context: TContext) => boolean;
}

export interface ProjectAffiliateCompanyContractRecordSubmission {
  projectId: string;
  contractType: ProjectAffiliateCompanyContractType;
  contractReference: string;
  contractName: string;
  signedAt: string;
  amountNature?: "fixed" | "uncapped" | "unconfirmed";
  amountCents?: string | null;
  rightsObligationsSummary: string;
  companyEntityId: string;
  idempotencyKey: string;
  file: Blob;
  fileName: string;
  isCurrent: () => boolean;
}

export interface ProjectAffiliateCompanyContractRecordAttemptState {
  submission: ProjectAffiliateCompanyContractRecordSubmission | null;
  uploadedFileId: string | null;
  uploadPromise: Promise<PrivateFileReadModel> | null;
  requestPromise: Promise<ProjectAffiliateCompanyContractReadModel> | null;
}

export interface SupplementProjectAffiliateBusinessEvidencePayload {
  businessType: ProjectAffiliateBusinessFactType;
  fileId: string;
  idempotencyKey: string;
  description: string;
}

export interface RecordProjectProxyPaymentPayload {
  paidAt: string;
  amountCents: string;
  generalContractorName: string;
  paidTargetName: string;
  paymentType: "material" | "equipment" | "labor" | "professional_subcontract" | "other";
  description?: string;
  voucherFileId: string;
  confirmationPassword: string;
  contractId?: string;
  settlementId?: string;
}

export interface RecordProjectUpstreamSettlementPayload {
  settledAt: string;
  reportedAmountCents: string;
  approvedAmountCents: string;
  approvingPartyName: string;
  periodLabel: string;
  isFinal?: boolean;
  description?: string;
  voucherFileId: string;
}

export interface ConfirmProjectUpstreamSettlementPayload {
  confirmationPassword: string;
}

export interface RecordProjectOwnerContractPayload {
  ownerName: string;
  contractName: string;
  contractCode: string;
  signedAt: string;
  amountCents: string;
  taxRateBps: number;
  pricingMethod: string;
  paymentTermsSummary: string;
  retentionSummary: string;
  fileId: string;
}

export interface ConfirmProjectOwnerContractPayload {
  confirmationPassword: string;
}

export interface RequestSettlementExceptionQuotaPayload {
  contractId: string;
  amountCents: string;
  reason: string;
  validUntil: string;
  attachmentFileId: string;
}

export interface ReviewSettlementExceptionQuotaPayload {
  decision: "approve" | "reject";
  confirmationPassword: string;
  comment?: string;
}

export type ProjectExpenseType =
  | "sporadic_payment"
  | "loan_reserve"
  | "comprehensive_expense"
  | "reimbursement"
  | "spot_purchase";

export type ProjectExpenseSubtype =
  | "sporadic_material"
  | "sporadic_machinery"
  | "sporadic_labor"
  | "temporary_service"
  | "other_sporadic"
  | "employee_loan"
  | "owner_loan"
  | "project_reserve"
  | "travel"
  | "entertainment"
  | "reimbursement"
  | "spot_material_purchase"
  | "spot_tool_purchase"
  | "spot_service_purchase"
  | "spot_other_purchase";

export type ProjectExpensePaymentMethod =
  | "cash"
  | "wechat"
  | "alipay"
  | "bank_transfer"
  | "other";

export interface CreateProjectExpenseRequestPayload {
  code: string;
  expenseType: ProjectExpenseType;
  expenseSubtype: ProjectExpenseSubtype;
  paymentSubject: string;
  reason: string;
  requestedAmountCents: string;
  paymentMethod: ProjectExpensePaymentMethod;
  counterpartyName?: string;
  counterpartyAccountName?: string;
  counterpartyBankName?: string;
  counterpartyBankAccount?: string;
  handlerUserId?: string;
  attachmentFileId?: string;
}

export interface ReviewProjectExpenseApprovalPayload {
  decision: "approve" | "reject" | "return_to_previous";
  approvedAmountCents?: string;
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
  expectedExpenseUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

export interface VoidProjectExpenseRequestPayload {
  reason: string;
}

export interface RecordProjectExpenseExecutionPayload {
  amountCents: string;
  paidAt: string;
  voucherFileId: string;
  confirmationPassword: string;
  expectedExpenseUpdatedAt: string;
  idempotencyKey: string;
}

export interface ProjectExpenseExecutionContext {
  expectedExpenseUpdatedAt: string;
}

export interface RecordProjectExpenseExecutionWithUploadInput<TContext> {
  amountCents: string;
  paidAt: string;
  confirmationPassword: string;
  expectedExpenseUpdatedAt: string;
  idempotencyKey: string;
  file: Blob;
  fileName: string;
  context: TContext;
  isCurrent: (context: TContext) => boolean;
}

export interface ProjectExpenseExecutionRecordSubmission {
  projectId: string;
  expenseRequestId: string;
  amountCents: string;
  paidAt: string;
  confirmationPassword: string;
  expectedExpenseUpdatedAt: string;
  idempotencyKey: string;
  file: Blob;
  fileName: string;
  isCurrent: () => boolean;
}

export interface ProjectExpenseExecutionRecordAttemptState {
  submission: ProjectExpenseExecutionRecordSubmission | null;
  confirmationPasswordRejected: boolean;
  preflightVerified: boolean;
  preflightPromise: Promise<ProjectExpenseApprovalLifecycleDetailReadModel> | null;
  uploadedFileId: string | null;
  uploadPromise: Promise<PrivateFileReadModel> | null;
  requestPromise: Promise<unknown> | null;
}

export interface RecordProjectExpensePurchaseExecutionPayload {
  executedAt: string;
  note?: string;
  confirmationPassword: string;
}

export interface RecordProjectExpenseFinancePayload {
  amountCents: string;
  occurredAt: string;
  confirmationPassword: string;
  expectedExpenseUpdatedAt: string;
  idempotencyKey: string;
}

export interface ProjectExpenseFinanceContext {
  expectedExpenseUpdatedAt: string;
}

export interface ProjectExpenseFinanceRecordReadModel {
  id: string;
  idempotencyKey: string;
  projectId: string;
  projectExpenseRequestId: string;
  paymentRequestId: null;
  settlementId: null;
  direction: "outflow";
  amountCents: string;
  occurredAt: string;
  createdByUserId: string;
}

export interface RecordProjectExpenseFinanceWithPreflightInput<TContext> {
  amountCents: string;
  occurredAt: string;
  confirmationPassword: string;
  expectedExpenseUpdatedAt: string;
  idempotencyKey: string;
  context: TContext;
  isCurrent: (context: TContext) => boolean;
}

export interface ProjectExpenseFinanceRecordSubmission {
  projectId: string;
  expenseRequestId: string;
  amountCents: string;
  occurredAt: string;
  confirmationPassword: string;
  expectedExpenseUpdatedAt: string;
  idempotencyKey: string;
  isCurrent: () => boolean;
}

export interface ProjectExpenseFinanceRecordAttemptState {
  submission: ProjectExpenseFinanceRecordSubmission | null;
  confirmationPasswordRejected: boolean;
  preflightVerified: boolean;
  preflightPromise:
    | Promise<ProjectExpenseApprovalLifecycleDetailReadModel>
    | null;
  requestPromise:
    | Promise<ProjectExpenseFinanceRecordReadModel>
    | null;
}

export interface ProjectExpenseFinanceCompletionBaseline {
  projectId: string;
  expenseRequestId: string;
  expectedExpenseUpdatedAt: string;
  expectedPaidAmountCents: string;
  expectedFinanceRecordedAmountCents: string;
  expectedFinanceRemainingAmountCents: string;
  amountCents: string;
}

export interface ProjectExpenseRequestListReadModel {
  rows: Array<{
    id: string;
    code: string;
    expenseType: ProjectExpenseType;
    expenseSubtype: ProjectExpenseSubtype;
    paymentSubject: string;
    reason: string;
    requestedAmountCents: string;
    approvedAmountCents: string | null;
    paidAmountCents: string;
    paymentMethod: ProjectExpensePaymentMethod;
    counterpartyName: string | null;
    hasAttachment: boolean;
    hasApprovalPdf: boolean;
    isPurchaseExecuted: boolean;
    isReceiptConfirmed: boolean;
    purchaseExecutedAt: string | null;
    receiptConfirmedAt: string | null;
    status: string;
    currentHandlerNames?: string[];
    currentHandlerMode?: PendingHandlerMode;
    currentHandlerSubtitle?: string | null;
    createdAt: string;
    updatedAt: string;
    lifecycleUpdatedAt?: string | null;
    hasPersistentDraft?: false;
    availableActions?: string[];
    blockedReasons?: string[];
  }>;
  summary: {
    total: number;
    approvalPending: number;
    approvedPendingPayment: number;
    paid: number;
    paymentBlocked: number;
    totalRequestedCents: string;
    totalPaidCents: string;
  };
  view?: DraftLedgerView;
  hasPersistentDraft?: false;
  pagination?: LifecycleLedgerPageMeta;
  viewCounts?: LifecycleLedgerViewCount;
  statistics?: {
    formalTotal: number;
    pendingApproval: number;
    pendingPayment: number;
    paid: number;
    formalRequestedAmountCents: string;
    formalPaidAmountCents: string;
  };
}

export type WorkbenchCardTone = "default" | "primary" | "warning" | "danger" | "success";

export interface WorkbenchSummaryCardReadModel {
  id: string;
  title: string;
  count: number;
  description: string;
  targetPath: string;
  actionText: string;
  tone: WorkbenchCardTone;
}

export interface WorkbenchSummaryReadModel {
  generatedAt: string;
  visibleProjectCount: number;
  cards: WorkbenchSummaryCardReadModel[];
}

export type WorkItemQueueKey = "pending" | "blocked" | "started" | "drafts";
export type ApprovalCenterViewKey = "pendingApproval" | "upcomingApproval" | "startedByMe" | "handledByMe";

export interface WorkItemReadModel {
  reminderId?: string;
  latestInAppReminder?: {
    id: string;
    actorName: string;
    remindedAt: string;
    note: string | null;
  } | null;
  noticeKey?: string;
  contractRelationshipLabel?: string; signingParty?: string; accountingEffect?: string;
  id: string;
  type: "draft" | "contract_takeover" | "archive" | "approval" | "payment_execution" | "procurement" | "blocker";
  title: string;
  projectName: string;
  projectId?: string;
  businessCode: string;
  businessType?: string;
  businessTypeLabel?: string | null;
  businessId?: string;
  approvalInstanceId?: string;
  progressInstanceId?: string;
  progressBusinessType?: string | null;
  progressBusinessId?: string | null;
  amountText: string;
  currentNode: string;
  currentNodeIndex?: number;
  totalNodeCount?: number;
  myUpcomingNodeIndex?: number | null;
  myUpcomingNodeName?: string | null;
  nodesAheadCount?: number | null;
  canRemind?: boolean;
  dutyStepKey?: string;
  nodeIndex?: number;
  currentHandlerNames?: string[];
  currentHandlerMode?: PendingHandlerMode;
  currentHandlerSubtitle?: string | null;
  stayedText: string;
  nextAction: string;
  targetPath: string;
  tone: WorkbenchCardTone;
  ageDays?: number;
  agingStatus?: "current" | "long_running" | "stale";
  submittedAt?: string | null;
  summary?: string | null;
  summaryTags?: string[];
  handlerName?: string | null;
  applicantName?: string | null;
  purchaserName?: string | null;
  payerName?: string | null;
  payeeName?: string | null;
  businessStatus?: string;
  overdue?: boolean;
  canHandle?: boolean;
  canWithdraw?: boolean;
  withdrawHint?: string | null;
  parallelCompletion?: { completed: number; total: number };
  actionGroup?: WorkItemActionGroupKey;
}

export type WorkItemActionGroupKey =
  | "approval"
  | "review"
  | "procurement"
  | "payment"
  | "supplement"
  | "other";

export interface WorkItemActionGroupReadModel {
  key: Exclude<WorkItemActionGroupKey, "other">;
  title: string;
  description: string;
  count: number;
  targetPath: string;
  items: WorkItemReadModel[];
}

export interface WorkItemsApprovalCenterMeta {
  pendingApprovalTotal: number;
  upcomingApprovalTotal?: number;
  startedByMeTotal: number;
  handledByMeTotal: number;
}

export interface WorkItemsReadModel {
  noticePage?: { offset: number; size: number };
  noticeIndexVersion?: string;
  recentNotices?: WorkItemReadModel[];
  generatedAt: string;
  visibleProjectCount: number;
  queues: Record<WorkItemQueueKey, WorkItemReadModel[]>;
  queueMeta?: Record<WorkItemQueueKey, {
    total: number;
    returned: number;
    truncated: boolean;
  }>;
  approvalCenter: Record<Exclude<ApprovalCenterViewKey, "upcomingApproval">, WorkItemReadModel[]> & {
    upcomingApproval?: WorkItemReadModel[];
  };
  approvalCenterMeta?: WorkItemsApprovalCenterMeta;
  /** 左侧导航栏红点计数（键为 route-records.ts 中的菜单路径，值为正整数）。 */
  navBadgeCounts?: Record<string, number>;
  /** 首页动作分组；缺失时首页降级到四队列（兼容旧接口桩）。 */
  groups?: WorkItemActionGroupReadModel[];
}

export interface LedgerExportQueryParams {
  projectId?: string;
  dateFrom?: string;
  dateTo?: string;
  status?: string;
  keyword?: string;
  columns?: readonly string[];
  sort?: string;
}
