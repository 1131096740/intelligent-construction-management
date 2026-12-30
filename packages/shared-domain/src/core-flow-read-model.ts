import type { BusinessAction } from "./permissions";
import type { MoneyCents } from "./money";
import type { SettlementStatus } from "./statuses";
import type { ContractSettlementMode } from "./contract-settlement-mode";
import type {
  ContractLifecycleCapabilities,
  ContractLifecycleStage
} from "./contract-lifecycle";

export const CORE_FLOW_READ_ENDPOINTS = {
  contractDetail: "/contracts/:contractId",
  settlementDetail: "/settlements/:settlementId",
  paymentDetail: "/payments/:paymentId",
  contractPaymentApplication: "/payments/contract-application"
} as const;

export type CoreFlowTone = "default" | "primary" | "warning" | "danger" | "success";

export interface DetailMetaItem {
  label: string;
  value: string;
  tone?: CoreFlowTone;
}

export interface BusinessChainLink {
  label: string;
  to: string;
}

export interface DetailStep {
  label: string;
  status: string;
  tone: CoreFlowTone;
  owner?: string;
}

export interface ContractPaymentTermStageReadModel {
  id: string;
  version: string;
  paymentTermsVersion: string;
  status: string;
  contractVersion: string;
  basis: string;
  ratio: string;
  accountPeriod: string;
  triggerEvent: string;
  advanceDeductionMode?: string;
  advanceDeductionRatioBps?: number | null;
  advanceDeductionStartRatioBps?: number | null;
}

export interface ContractSettlementPaymentSummaryItem {
  label: string;
  value: string;
  tone?: CoreFlowTone;
}

export interface ContractSettlementLedgerRowReadModel {
  id: string;
  settlementNo: string;
  period: string;
  settlementDate: string;
  settlementMethod: string;
  currentAmount: string;
  deductionAmount?: string;
  retentionWithheldAmount?: string;
  payableAmount?: string;
  cumulativeBeforeAmount: string;
  cumulativeAfterAmount: string;
  approvalStatus: string;
  archiveStatus: string;
  detailPath?: string;
}

export interface ContractPaymentLedgerRowReadModel {
  id: string;
  paymentNo: string;
  settlementNo: string;
  requestedAmount: string;
  approvedAmount: string;
  paidAmount: string;
  paymentDate: string;
  approvalStatus: string;
  paymentStatus: string;
  voucherStatus: string;
  detailPath?: string;
}

export interface ContractSettlementPaymentReadModel {
  summary: ContractSettlementPaymentSummaryItem[];
  settlementRows: ContractSettlementLedgerRowReadModel[];
  paymentRows: ContractPaymentLedgerRowReadModel[];
  calculationNote: string;
  paidTotalCents?: string;
  settledTotalCents?: string;
  invoicedTotalCents?: string;
}

export interface ContractArchiveFileReadModel {
  archiveRecordId: string;
  archiveProtocolVersion?: 1 | 2;
  evidenceId?: string;
  displayOrder?: number;
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  status: string;
  statusLabel: string;
  uploadedByName: string;
  createdAt: string;
  confirmedByName: string | null;
  confirmedAt: string | null;
  canDownload: boolean;
  disabledReason: string | null;
}

export interface ContractFormalFileReadModel {
  formalFileId: string;
  purpose: "approval_original" | "mutually_signed_final";
  fileId: string;
  fileName: string;
  pageCount: number;
  sourceRevision: number;
  documentContentRevision: number | null;
  documentContentFingerprint: string | null;
  status: string;
  uploadedByUserId: string;
  confirmedByUserId: string | null;
  confirmedAt: string | null;
}

export interface ContractSealTaskReadModel {
  id: string;
  status: string;
  handlerUserId: string;
  approvedByUserId: string | null;
  approvedAt: string | null;
  completedByUserId: string | null;
  completedAt: string | null;
}

export type ContractSigningMaterialChangeStatus =
  | "approved_pending_seal"
  | "in_seal"
  | "seal_approved_pending_archive"
  | "pending_archive_confirm";

export interface ContractSigningMaterialChangeContextReadModel {
  expectedRevision: number;
  expectedSealTaskId: string;
  expectedStatus: ContractSigningMaterialChangeStatus;
}

export interface EvidenceFileReadModel {
  recordId: string;
  fileId: string;
  fileName: string;
  purpose: string;
  mimeType: string;
  sizeBytes: number;
  status: string;
  statusLabel: string;
  uploadedByName: string;
  uploadedAt: string;
  confirmedByName: string | null;
  confirmedAt: string | null;
  canDownload: boolean;
  disabledReason: string | null;
  /** Stable machine-readable purpose for business evidence introduced by governed flows. */
  purposeKey?:
    | "legacy_archive"
    | "counterparty_signed_original"
    | "final_internal_signed_copy";
  /** Rendering state is separate from the evidence record status. */
  generationStatus?:
    | "not_applicable"
    | "pending"
    | "generating"
    | "completed"
    | "failed";
  /** Explains download availability without requiring clients to infer it from colors or labels. */
  downloadability?:
    | "available"
    | "pending_generation"
    | "pending_confirmation"
    | "unavailable";
}

export interface DetailActionReadModel {
  key: string;
  label: string;
  kind: "primary" | "normal" | "danger";
  enabled: boolean;
  disabledReason: string | null;
  requiredAction?: BusinessAction;
  requiresPassword?: boolean;
  requiresComment?: boolean;
  requiresFile?: boolean;
  requiresSelfReviewConfirmation?: boolean;
}

export interface ApprovalTimelineItemReadModel {
  id: string;
  action: string;
  actionLabel: string;
  actorUserId: string;
  actorName: string;
  comment: string | null;
  nodeName: string | null;
  roleName: string | null;
  selfReview: boolean;
  selfReviewReason: string | null;
  createdAt: string;
}

export interface ContractV2LifecycleActionReadModel {
  key: "confirm_seal_v2" | "archive_signed_v2" | "submit_archive_v2" | "confirm_archive_v2" | "return_archive_v2";
  eligible: boolean;
  /** Commands still recheck the current authority in their own transaction. */
  enabled: boolean;
  reason: string | null;
}

export interface ContractV2PendingArchiveReviewReadModel {
  reviewId: string;
  submittedByUserId: string;
  submittedByName: string;
  submittedAt: string;
  files: Array<{
    fileId: string;
    fileName: string;
    sizeBytes: number;
    displayOrder: number;
    canDownload: boolean;
  }>;
}

export interface ContractV2ReturnedArchiveReviewReadModel {
  reviewId: string;
  returnReason: string;
  reviewedByName: string;
  reviewedAt: string;
}

export type ContractV2LifecycleReadModel = {
  protocolVersion: 2;
  contractVersionId: string;
  webWriteReleased: boolean;
  sealAction: ContractV2LifecycleActionReadModel;
  archiveAction: ContractV2LifecycleActionReadModel;
  submitArchiveAction?: ContractV2LifecycleActionReadModel;
  confirmArchiveAction?: ContractV2LifecycleActionReadModel;
  returnArchiveAction?: ContractV2LifecycleActionReadModel;
} & ({
  status: "unavailable";
  state: "unavailable";
  reason: string;
} | {
  status: "ready";
  source: "generated_approval";
  scope: "inside_original" | "outside_original" | "upward_original";
  actorUserId: string;
  approvalInstanceId: string;
  sealTaskId: string;
  documentContentRevision: number;
  documentContentFingerprint: string;
  state: "pending_seal" | "pending_archive" | "pending_archive_confirm" | "archived";
  archiveMode?: "direct_self_confirm" | "submit_for_director_confirm" | "director_review" | "none";
  pendingArchiveReview?: ContractV2PendingArchiveReviewReadModel | null;
  lastReturnedArchiveReview?: ContractV2ReturnedArchiveReviewReadModel | null;
  sealOutcome: { status: "pending" | "completed"; completedAt: string | null; completedByUserId: string | null };
  /** Stored metadata only; real bytes are revalidated by the command. */
  approvalSource: { status: "references_ready" };
  signedFilePolicy: {
    mimeType: "application/pdf";
    mimeTypes?: readonly ("application/pdf" | "image/jpeg" | "image/png" | "image/webp")[];
    minCount: 1;
    maxCount: 20;
    ordered: true;
  };
});

export type CorrectableEffectiveContractTypeKey = "other" | "general_direct_payment";

export interface ContractEffectiveTypeCorrectionContextReadModel {
  canCorrect: boolean;
  currentContractTypeKey: CorrectableEffectiveContractTypeKey;
  targetContractTypeKey: CorrectableEffectiveContractTypeKey;
  currentSettlementMode: ContractSettlementMode;
  targetSettlementMode: ContractSettlementMode;
  blockedReason: string | null;
}

export interface DirectPaymentUnconfirmedCostReminderReadModel {
  paidCents: MoneyCents;
  confirmedWorkCompletionCents: MoneyCents;
  unconfirmedPaidCents: MoneyCents;
  canRegisterWorkCompletion: boolean;
  message: string;
}

export interface ProjectDirectPaymentUnconfirmedCostItemReadModel {
  contractId: string;
  contractVersionId: string;
  contractCode: string;
  contractName: string;
  counterpartyName: string;
  paidCents: MoneyCents;
  confirmedWorkCompletionCents: MoneyCents;
  unconfirmedPaidCents: MoneyCents;
  detailPath: string;
}

export interface ProjectDirectPaymentUnconfirmedCostSummaryReadModel {
  count: number;
  totalUnconfirmedPaidCents: MoneyCents;
  items: ProjectDirectPaymentUnconfirmedCostItemReadModel[];
}

export interface ContractDetailReadModel {
  v2Lifecycle?: ContractV2LifecycleReadModel;
  richBodyDocument?: { title: string; revision: number; pdfFileName: string };
  richBodyLifecycle?: {
    status: string;
    counterpartySignedFiles: Array<{ fileId: string; originalName: string }>;
  };
  businessEntrySubmissions?: Array<{
    approvalInstanceId: string;
    snapshot: import("./business-entry-definition").BusinessEntryFrozenSnapshot;
  }>;
  id: string;
  contractId?: string;
  projectId?: string;
  contractTypeKey?: string | null;
  settlementMode?: ContractSettlementMode | null;
  typeCorrectionContext?: ContractEffectiveTypeCorrectionContextReadModel | null;
  directPaymentCostReminder?: DirectPaymentUnconfirmedCostReminderReadModel | null;
  counterpartyName?: string;
  applicantName?: string | null;
  canCreatePayment?: boolean;
  contractVersionId: string;
  title: string;
  meta: DetailMetaItem[];
  baseInfo: DetailMetaItem[];
  effectivenessSteps: DetailStep[];
  paymentTermStages: ContractPaymentTermStageReadModel[];
  settlementBlockMessage: string;
  settlementPayment: ContractSettlementPaymentReadModel;
  archiveFiles: ContractArchiveFileReadModel[];
  formalFiles?: ContractFormalFileReadModel[];
  ownerContractRisk?: {
    status: "clear" | "missing_owner_contract" | "exceeds_owner_contract" | "uncapped_owner_contract";
    ownerContractAmountCents: MoneyCents;
    downstreamContractAmountCents: MoneyCents;
    excessAmountCents: MoneyCents;
    message: string;
    requiresExplicitConfirmation: boolean;
  };
  sealTask?: ContractSealTaskReadModel | null;
  signingMaterialChangeContext?: ContractSigningMaterialChangeContextReadModel | null;
  approvalTimeline: ApprovalTimelineItemReadModel[];
  availableActions: DetailActionReadModel[];
  availableActionKeys: string[];
  reviewApprovalContext: ContractApprovalReviewContextReadModel | null;
  withdrawApprovalContext: ContractApprovalWithdrawalContextReadModel | null;
  contractLifecycleStage?: ContractLifecycleStage;
  contractLifecycleCapabilities?: ContractLifecycleCapabilities;
  /** An ended application is retained for history and deliberately has no write actions. */
  historyReadOnly?: boolean;
  lifecycleKind?: "pristine_draft" | "approval_draft" | "formal_record";
  lifecycleBlockers?: string[];
  draftRevision?: number;
  documentContentRevision: number | null;
  documentContentFingerprint: string | null;
  lifecycleUpdatedAt?: string;
  primaryAction: string | null;
  disabledReasons: string[];
  chainLinks: BusinessChainLink[];
  changeVersions?: Array<{
    versionNo: number;
    status: string;
    changeType: string;
    changeReason: string | null;
    changeDirection: string | null;
    changeAmountCents: MoneyCents | null;
    amountCents: MoneyCents;
    approvalRoute: string[];
    archiveEffect: {
      status: "pending" | "completed";
      replacesVersionNo: number;
      beforeAmountCents: MoneyCents;
      afterAmountCents: MoneyCents;
      /** 已完成替代不会改写历史业务记录所引用的合同版本。 */
      historyReferencesStable: true;
    } | null;
  }>;
}

export interface ContractApprovalReviewContextReadModel {
  expectedParallelApprovalEpoch?: string;
  expectedContractUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

export interface ContractApprovalWithdrawalContextReadModel {
  expectedContractUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

export interface SettlementPaymentRuleReadModel {
  id: string;
  stage: string;
  ratio: string;
  accountPeriod: string;
  invoiceRequirement: string;
  triggerCondition: string;
  paymentRequestStatus: string;
}

export interface SettlementPayableCalculationItemReadModel {
  label: string;
  value: string;
  tone?: CoreFlowTone;
}

export interface SettlementApprovalWithdrawalContextReadModel {
  expectedSettlementUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

export interface SettlementPayableCalculationReadModel {
  items: SettlementPayableCalculationItemReadModel[];
  note: string;
}

export interface SettlementLineReadModel {
  id: string;
  sourceType: "contract_bill_row" | "visa_change" | "manual_adjustment";
  sourceLabel: string;
  name: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  taxInclusiveUnitPrice: string;
  taxExclusiveUnitPrice: string;
  taxRate: string;
  calculationMode: "legacy" | "normal_auto" | "manual_amount" | "visa_change" | "manual_adjustment";
  amount: string;
  amountCents: MoneyCents;
  taxInclusiveAmount: string;
  taxExclusiveAmount: string;
  taxAmount: string;
  taxBreakdownNote: string;
  reason: string;
  overageReason: string;
  remark: string;
}

export type SettlementPaymentPayableState =
  | "available"
  | "exhausted"
  | "non_payable_negative"
  | "non_payable_zero";

export type SettlementPaymentBlockCode =
  | "none"
  | "not_effective"
  | "non_payable_negative"
  | "non_payable_zero"
  | "non_payable_zero_retention_withheld"
  | "remaining_exhausted"
  | "remaining_exhausted_retention_pending"
  | "fully_paid";

export interface SettlementPaymentEligibilityReadModel {
  canCreatePayment: boolean;
  blocked: boolean;
  blockCode: SettlementPaymentBlockCode;
  payableState: SettlementPaymentPayableState;
  hasRetentionWithheld: boolean;
}

export type SettlementSignatureGenerationStateReadModel =
  | "waiting"
  | "generating"
  | "failed"
  | "completed";

export interface SettlementDetailReadModel {
  businessEntryHistory?: import("./business-entry-definition").BusinessEntryFrozenSnapshot[];
  id: string;
  settlementId: string;
  status?: SettlementStatus;
  governanceVersion?: number;
  paymentEligibility?: SettlementPaymentEligibilityReadModel;
  archiveProgressVisible?: boolean;
  draftExcelAvailable?: boolean;
  signatureGenerationState?: SettlementSignatureGenerationStateReadModel;
  projectName?: string | null;
  contractCode?: string | null;
  contractName?: string | null;
  counterpartyName?: string | null;
  applicantName?: string | null;
  isFinalSettlement?: boolean;
  title: string;
  meta: DetailMetaItem[];
  baseInfo: DetailMetaItem[];
  taxFactSummary: DetailMetaItem[];
  effectivenessSteps: DetailStep[];
  archiveResponsibilities: string[];
  paymentRules: SettlementPaymentRuleReadModel[];
  settlementLines: SettlementLineReadModel[];
  payableCalculation: SettlementPayableCalculationReadModel;
  paymentBlockMessage: string;
  archiveFiles: EvidenceFileReadModel[];
  approvalTimeline: ApprovalTimelineItemReadModel[];
  availableActions: DetailActionReadModel[];
  availableActionKeys: string[];
  lifecycleUpdatedAt: string;
  withdrawApprovalContext: SettlementApprovalWithdrawalContextReadModel | null;
  primaryAction: string | null;
  disabledReasons: string[];
  chainLinks: BusinessChainLink[];
}

export interface PaymentDetailReadModel {
  /** Protocol ownership is independent of actor authority and fund capacity. */
  registeredExecutionCapability?: {
    supportedDomain: boolean;
    allowedActor: boolean;
    workflowReady: boolean;
    canSupplementVoucher: boolean;
    blockedReason: string | null;
  };
  projectId?:string;
  businessEntryHistory?: import("./business-entry-definition").BusinessEntryFrozenSnapshot[];
  id: string;
  paymentId?: string;
  /** True only when payment execution is construction-enterprise affiliate direct payment (`paymentSubjectType === "affiliate"`). */
  isAffiliateDirectPayment?: boolean;
  /** True only when the current actor's serial approval completes the final node and may adjust `approvedAmountCents`. */
  canAdjustApprovedAmount?: boolean;
  canVoidRemaining?: boolean;
  remainingWithdrawnCents?: MoneyCents | null;
  remainingVoidedAt?: string | null;
  remainingVoidReason?: string | null;
  projectName?: string | null;
  contractId?: string | null;
  contractCode?: string | null;
  contractName?: string | null;
  payerCompanyName?: string | null;
  payeeName?: string | null;
  payeeAccountName?: string | null;
  payeeBankName?: string | null;
  payeeBankAccount?: string | null;
  applicantName?: string | null;
  submittedAt?: string | null;
  paymentMatter?: string | null;
  amountCalculationExplanation?: string | null;
  title: string;
  paidAmountCents?: MoneyCents;
  grossPaidAmountCents?: MoneyCents;
  refundedAmountCents?: MoneyCents;
  correctionDeltaCents?: MoneyCents;
  refunds?: Array<{
    id: string;
    paymentExecutionId: string;
    amountCents: MoneyCents;
    receivedAt: string;
    fundRegistrationId: string | null;
  }>;
  meta: DetailMetaItem[];
  baseInfo: DetailMetaItem[];
  approvalSteps: DetailStep[];
  executionSteps: DetailStep[];
  executionAllocations: Array<{
    id: string;
    executionCode: string;
    settlementNo: string;
    stageName: string;
    allocationType: string;
    amountCents: MoneyCents;
  }>;
  executionCoverages: Array<{
    id: string;
    executionCode: string;
    paidAt: string;
    paidAmount: string;
    voucherName: string;
    financeRecordedAmount: string;
    unrecordedAmount: string;
    coverageStatus: string;
  }>;
  evidenceFiles: EvidenceFileReadModel[];
  approvalTimeline: ApprovalTimelineItemReadModel[];
  availableActions: DetailActionReadModel[];
  availableActionKeys: string[];
  primaryAction: string | null;
  disabledReasons: string[];
  traceRules: string[];
  executionBlockMessage: string;
  chainLinks: BusinessChainLink[];
  directPaymentSummary?: DirectPaymentSummaryReadModel;
  advanceWarning?: ContractAdvanceWarningReadModel;
  advanceSummary?: ContractAdvanceSummaryReadModel;
}

export interface ContractAdvanceWarningReadModel {
  thresholdRatioBps: number;
  thresholdPercentText: string;
  unlimitedContractTotal: boolean;
  contractAmountCents: MoneyCents | null;
  existingAdvanceOccupiedCents: MoneyCents;
  currentRequestAmountCents: MoneyCents;
  projectedCumulativeAdvanceCents: MoneyCents;
  singleRequestRatioBps: number | null;
  singleRequestPercentText: string | null;
  cumulativeRatioBps: number | null;
  cumulativePercentText: string | null;
  singleRequestExceedsThreshold: boolean;
  cumulativeExceedsThreshold: boolean;
  exceedsThreshold: boolean;
  severity: "none" | "info" | "warning";
  label: string | null;
  message: string | null;
}

export interface ContractAdvanceSummaryReadModel {
  unlimitedTotal: boolean;
  contractAmountCents: MoneyCents | null;
  contractOccupiedCents: MoneyCents;
  contractRemainingCents: MoneyCents | null;
  advancePaidCents: MoneyCents;
  advanceInFlightCents: MoneyCents;
  historicalUnsettledAdvanceCents: MoneyCents;
  existingAdvanceOccupiedCents: MoneyCents;
  warningThresholdRatioBps: number;
  warningThresholdPercentText: string;
  warningThresholdAmountCents: MoneyCents | null;
  currentWarning: ContractAdvanceWarningReadModel;
}

export type ContractPaymentApplicationSectionType =
  | "advance"
  | "progress"
  | "final"
  | "retention";

export type ContractPaymentApplicationMode =
  | "generic_contract_stage"
  | "text_agreement"
  | "contract_advance"
  | "settlement_required";

export interface ContractPaymentStageOptionReadModel {
  paymentTermsStageId: string;
  paymentTermsVersionId: string;
  name: string;
  stageType: string;
  basis: string;
  triggerAnchor: string;
  triggerEvent: string;
  dueDays: number;
  requiresInvoice: boolean;
  allowsInstallments: boolean;
  payableCents: MoneyCents;
  occupiedCents: MoneyCents;
  maxRequestableCents: MoneyCents;
  disabledReason: string | null;
}

export interface ContractPaymentApplicationPreviewReadModel {
  contract: {
    contractId: string;
    contractVersionId: string;
    contractNo: string;
    contractName: string;
    contractVersion: string;
    contractTypeKey: string | null;
    projectId: string;
    projectName: string;
  };
  paymentMode: ContractPaymentApplicationMode;
  availableStages: ContractPaymentStageOptionReadModel[];
  textAgreement?: { paymentTermsVersionId: string; agreementText: string; fingerprint: string };
  paymentAgreementText?: string | null;
  advanceSummary?: ContractAdvanceSummaryReadModel;
  genericContractCapacity: {
    contractAmountCents: MoneyCents | null;
    contractOccupiedCents: MoneyCents;
    contractRemainingCents: MoneyCents | null;
  };
  directPaymentSummary: DirectPaymentSummaryReadModel;
  asOf: string;
  includedSettlements: Array<{
    settlementId: string;
    settlementNo: string;
    period: string;
    amountCents: MoneyCents;
    status: string;
    isFinal: boolean;
  }>;
  capacity: {
    cumulativeEffectiveSettlementCents: MoneyCents;
    systemCumulativeEffectiveSettlementCents?: MoneyCents;
    historicalSettledCents?: MoneyCents;
    duePayableCents: MoneyCents | null;
    occupiedCents: MoneyCents;
    historicalOccupiedCents?: MoneyCents;
    actualPaidCents: MoneyCents;
    approvalPendingCents: MoneyCents;
    approvedPendingCents: MoneyCents;
    proxyPaidCents: MoneyCents;
    historicalPaidCents?: MoneyCents;
    historicalApprovalPendingCents?: MoneyCents;
    historicalApprovedPendingCents?: MoneyCents;
    historicalProxyPaidCents?: MoneyCents;
    historicalRetentionWithheldCents?: MoneyCents;
    historicalRetentionReleasedCents?: MoneyCents;
    historicalOtherConfirmedOccupancyCents?: MoneyCents;
    advanceDeductionCents: MoneyCents;
    maxRequestableCents: MoneyCents | null;
  };
  advanceDeduction: {
    paidAdvanceCents: MoneyCents;
    systemPaidAdvanceCents?: MoneyCents;
    historicalAdvancePaidCents?: MoneyCents;
    historicalAdvanceDeductedCents?: MoneyCents;
    currentDeductionCents: MoneyCents;
    remainingAdvanceToDeductCents: MoneyCents;
  };
  capacityExplanation: Array<{
    label: string;
    amountCents: MoneyCents;
    operator: "add" | "subtract" | "result";
    note?: string;
    tone?: CoreFlowTone;
  }>;
  historicalBalance?: {
    settledCents: MoneyCents;
    approvalPendingPaymentCents: MoneyCents;
    approvedPendingPaymentCents: MoneyCents;
    paidCents: MoneyCents;
    proxyPaidCents: MoneyCents;
    advancePaidCents: MoneyCents;
    advanceDeductedCents: MoneyCents;
    retentionWithheldCents: MoneyCents;
    retentionReleasedCents: MoneyCents;
    otherConfirmedOccupancyCents: MoneyCents;
  };
  sections: Array<{
    type: ContractPaymentApplicationSectionType;
    title: string;
    rows: Array<{
      id: string;
      source: string;
      settlementId: string | null;
      settlementNo: string | null;
      currentSettlementAmountCents: MoneyCents;
      cumulativeBeforeAmountCents: MoneyCents;
      cumulativeAfterAmountCents: MoneyCents;
      effectiveAt: string | null;
      expectedPayableAt: string | null;
      paymentRule: string;
      invoiceRequirement: string;
      isDue: boolean;
      includableAmountCents: MoneyCents;
    }>;
  }>;
  formula: string;
}

export interface DirectPaymentSummaryReadModel {
  amountNature: "fixed_limit" | "unlimited_total";
  unlimitedTotal: boolean;
  cumulativeRequestedCents: MoneyCents;
  cumulativeApprovedCents: MoneyCents;
  cumulativePaidCents: MoneyCents;
  afterCurrentRequestCents?: MoneyCents;
  paymentMatter?: string | null;
  amountCalculationExplanation?: string | null;
}

export type ContractBusinessOptionSource = "system" | "historical_takeover";

export interface ContractBusinessOptionReadModel {
  contractId: string;
  contractVersionId: string | null;
  contractNo: string;
  contractName: string;
  contractTypeKey: string | null;
  settlementMode?: ContractSettlementMode | null;
  counterparty: string;
  amountCents: MoneyCents;
  versionLabel: string;
  contractStatus: string;
  contractStatusLabel: string;
  paymentSubjectType?: "our_company" | "affiliate";
  contractSourceKind?: "system_contract" | "affiliate_contract_fact";
  affiliateContractFactId?: string | null;
  affiliateContractLedgerId?: string | null;
  affiliateName?: string | null;
  affiliateSourceMode?: "approved_new_contract" | "post_sign_record" | "historical_takeover" | null;
  affiliateSettlements?: Array<{
    settlementFactId: string;
    settlementLedgerId: string;
    periodLabel: string;
    settledAt: string;
    netConfirmedCents: MoneyCents;
  }>;
  source: ContractBusinessOptionSource;
  sourceLabel: string;
  takeoverLevel: string | null;
  takeoverStatus: string | null;
  takeoverStatusLabel: string | null;
  historicalBalanceConfirmedAt: string | null;
  canCreateSettlement: boolean;
  settlementUnavailableReason: string | null;
  canCreatePayment: boolean;
  canApplyContractDirectPayment?: true;
  canApplyContractAdvance?: true;
  paymentUnavailableReason: string | null;
  settlements: Array<{
    settlementId: string;
    settlementNo: string;
    periodLabel: string;
    amountCents: MoneyCents;
    payableAmountCents: MoneyCents;
    paidAmountCents: MoneyCents;
    status: string;
    statusLabel: string;
    canCreatePayment: boolean;
    unavailableReason: string | null;
  }>;
}
