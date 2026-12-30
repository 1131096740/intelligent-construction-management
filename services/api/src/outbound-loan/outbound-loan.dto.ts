import { Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateNested
} from "class-validator";
import {
  OUTBOUND_LOAN_BORROWER_KINDS,
  OUTBOUND_LOAN_FUNDING_CHANNELS,
  type OutboundLoanBorrowerKind,
  type OutboundLoanFundingChannel
} from "@jiangkong/shared-domain";
import {
  SIX_STATE_REVIEW_STATUSES,
  type SixStateReviewStatus
} from "../common/six-state-review-lifecycle";

export const OUTBOUND_LOAN_ENTRY_MODES = ["approval", "backfill"] as const;
export type OutboundLoanEntryMode = (typeof OUTBOUND_LOAN_ENTRY_MODES)[number];

export const OUTBOUND_LOAN_PREFERRED_CHANNELS = ["company", "public_cash"] as const;
export type OutboundLoanPreferredChannel = (typeof OUTBOUND_LOAN_PREFERRED_CHANNELS)[number];

export const OUTBOUND_LOAN_DEDUCT_OPENING_TREATMENTS = [
  "post_opening_deduct",
  "included_in_opening"
] as const;
export type OutboundLoanDeductOpeningTreatment =
  (typeof OUTBOUND_LOAN_DEDUCT_OPENING_TREATMENTS)[number];

export const OUTBOUND_LOAN_ADD_OPENING_TREATMENTS = [
  "post_opening_add",
  "included_in_opening"
] as const;
export type OutboundLoanAddOpeningTreatment =
  (typeof OUTBOUND_LOAN_ADD_OPENING_TREATMENTS)[number];

export const OUTBOUND_LOAN_APPROVAL_ACTIONS = [
  "approve",
  "reject",
  "withdraw",
  "return_to_previous",
  "reject_previous"
] as const;
export type OutboundLoanApprovalAction = (typeof OUTBOUND_LOAN_APPROVAL_ACTIONS)[number];

export const OUTBOUND_LOAN_ALL_STATUSES = [
  "draft",
  "abandoned",
  "approval_pending",
  "rejected",
  "withdrawn",
  "approved_pending_disbursement",
  "partially_disbursed",
  "disbursed",
  "pending_review",
  "returned",
  "confirmed",
  "reversed",
  "cancelled"
] as const;
export type OutboundLoanStatus = (typeof OUTBOUND_LOAN_ALL_STATUSES)[number];

export const OUTBOUND_LOAN_SIX_STATE_LIST = SIX_STATE_REVIEW_STATUSES;
export type OutboundLoanSixState = SixStateReviewStatus;

/** @deprecated Use OUTBOUND_LOAN_SIX_STATE_LIST / SIX_STATE_REVIEW_STATUSES instead. */
export const OUTBOUND_LOAN_FIVE_STATE_LIST = OUTBOUND_LOAN_SIX_STATE_LIST;
/** @deprecated Use OutboundLoanSixState / SixStateReviewStatus instead. */
export type OutboundLoanFiveState = OutboundLoanSixState;

const UUID_OR_ID_MAX = 128;

export class OutboundLoanSourceAllocationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(UUID_OR_ID_MAX)
  sourceBatchId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;
}

export class AttachedBankFeeAllocationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(UUID_OR_ID_MAX)
  sourceBatchId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  amountYuan?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  amountCents?: string;
}

export class CreateOutboundLoanDto {
  @IsIn(OUTBOUND_LOAN_BORROWER_KINDS)
  borrowerKind!: OutboundLoanBorrowerKind;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerBusinessPartyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  borrowerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  projectId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "约定归还日期格式须为 YYYY-MM-DD" })
  expectedRepayOn?: string;

  @IsIn(OUTBOUND_LOAN_PREFERRED_CHANNELS)
  preferredFundingChannel!: OutboundLoanPreferredChannel;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  interestNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  evidenceFileId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  idempotencyKey!: string;
}

export class ResubmitOutboundLoanDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsIn(OUTBOUND_LOAN_BORROWER_KINDS)
  borrowerKind!: OutboundLoanBorrowerKind;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerBusinessPartyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  borrowerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  projectId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "约定归还日期格式须为 YYYY-MM-DD" })
  expectedRepayOn?: string;

  @IsIn(OUTBOUND_LOAN_PREFERRED_CHANNELS)
  preferredFundingChannel!: OutboundLoanPreferredChannel;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  interestNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  evidenceFileId?: string;
}

export class SaveOutboundLoanDraftDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsIn(OUTBOUND_LOAN_BORROWER_KINDS)
  borrowerKind!: OutboundLoanBorrowerKind;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerBusinessPartyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  borrowerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  projectId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "约定归还日期格式须为 YYYY-MM-DD" })
  expectedRepayOn?: string;

  @IsIn(OUTBOUND_LOAN_PREFERRED_CHANNELS)
  preferredFundingChannel!: OutboundLoanPreferredChannel;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  interestNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  evidenceFileId?: string;
}

export class AbandonOutboundLoanDraftDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class ActOutboundLoanDto {
  @IsIn(OUTBOUND_LOAN_APPROVAL_ACTIONS)
  action!: OutboundLoanApprovalAction;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedApprovalInstanceId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  expectedApprovalUpdatedAt?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  nodeIndex?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  confirmationPassword?: string;
}

export class AttachOutboundLoanEvidenceDto {
  @IsString()
  @MinLength(1)
  @MaxLength(UUID_OR_ID_MAX)
  evidenceFileId!: string;
}

export class DisburseOutboundLoanDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  scopeKey!: string;

  @IsIn(OUTBOUND_LOAN_DEDUCT_OPENING_TREATMENTS)
  openingTreatment!: OutboundLoanDeductOpeningTreatment;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedRegistrationId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "实际放款日期格式须为 YYYY-MM-DD" })
  paidOn!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  paymentMethod!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  evidenceReference!: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  voucherFileId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OutboundLoanSourceAllocationDto)
  sourceAllocations?: OutboundLoanSourceAllocationDto[];

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  directorProxyReason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  confirmationPassword?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  bankFeeCents?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AttachedBankFeeAllocationDto)
  feeSourceAllocations?: AttachedBankFeeAllocationDto[];

  @IsOptional()
  @IsBoolean({ message: "作废剩余未放款额度选项格式不正确" })
  voidRemainingAfterPayment?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  voidRemainingReason?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  idempotencyKey!: string;
}

export class UploadDisbursementVoucherDto {
  @IsString()
  @MinLength(1)
  @MaxLength(UUID_OR_ID_MAX)
  voucherFileId!: string;
}

export class ReverseOutboundLoanDisbursementDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  idempotencyKey!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  confirmationPassword!: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedRegistrationId?: string;
}

export class CreateOutboundLoanBackfillDto {
  @IsIn(OUTBOUND_LOAN_BORROWER_KINDS)
  borrowerKind!: OutboundLoanBorrowerKind;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerBusinessPartyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  borrowerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  projectId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "实际出借日期格式须为 YYYY-MM-DD" })
  disbursedOn!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "约定归还日期格式须为 YYYY-MM-DD" })
  expectedRepayOn?: string;

  @IsIn(OUTBOUND_LOAN_FUNDING_CHANNELS)
  fundingChannel!: OutboundLoanFundingChannel;

  @IsIn(OUTBOUND_LOAN_DEDUCT_OPENING_TREATMENTS)
  openingTreatment!: OutboundLoanDeductOpeningTreatment;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  scopeKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalChannelLabel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedRegistrationId?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OutboundLoanSourceAllocationDto)
  sourceAllocations?: OutboundLoanSourceAllocationDto[];

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  interestNote?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  evidenceReference!: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  evidenceFileId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  confirmationPassword?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  bankFeeCents?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AttachedBankFeeAllocationDto)
  feeSourceAllocations?: AttachedBankFeeAllocationDto[];

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  idempotencyKey!: string;
}

export class ConfirmOutboundLoanBackfillDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reviewNote!: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  confirmationPassword?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedRegistrationId?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OutboundLoanSourceAllocationDto)
  sourceAllocations?: OutboundLoanSourceAllocationDto[];

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  bankFeeCents?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AttachedBankFeeAllocationDto)
  feeSourceAllocations?: AttachedBankFeeAllocationDto[];
}

export class ReturnOutboundLoanBackfillDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  returnReason!: string;
}

export class ResubmitOutboundLoanBackfillDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsIn(OUTBOUND_LOAN_BORROWER_KINDS)
  borrowerKind!: OutboundLoanBorrowerKind;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerBusinessPartyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  borrowerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  projectId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "实际出借日期格式须为 YYYY-MM-DD" })
  disbursedOn!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "约定归还日期格式须为 YYYY-MM-DD" })
  expectedRepayOn?: string;

  @IsIn(OUTBOUND_LOAN_FUNDING_CHANNELS)
  fundingChannel!: OutboundLoanFundingChannel;

  @IsIn(OUTBOUND_LOAN_DEDUCT_OPENING_TREATMENTS)
  openingTreatment!: OutboundLoanDeductOpeningTreatment;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  scopeKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalChannelLabel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedRegistrationId?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OutboundLoanSourceAllocationDto)
  sourceAllocations?: OutboundLoanSourceAllocationDto[];

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  interestNote?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  evidenceReference!: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  evidenceFileId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class WithdrawOutboundLoanBackfillDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class SaveOutboundLoanBackfillDraftDto extends ResubmitOutboundLoanBackfillDto {}

export class CancelOutboundLoanBackfillDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  cancelReason?: string;
}

export class ReverseOutboundLoanBackfillDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  idempotencyKey!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  confirmationPassword!: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedRegistrationId?: string;
}

export class ListOutboundLoansQueryDto {
  @IsOptional()
  @IsIn(OUTBOUND_LOAN_ENTRY_MODES)
  entryMode?: OutboundLoanEntryMode;

  @IsOptional()
  @IsIn(OUTBOUND_LOAN_ALL_STATUSES)
  status?: OutboundLoanStatus;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  counterpartyKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  projectId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  overdueOnly?: "true" | "false";

  @IsOptional()
  @IsIn(["true", "false"])
  includeReversed?: "true" | "false";
}

export class BorrowerSummariesQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  overdueOnly?: "true" | "false";

  @IsOptional()
  @IsIn(["true", "false"])
  onlyOutstanding?: "true" | "false";
}

// =============================================================================
// Outbound Loan Repayments DTOs
// =============================================================================

export class CreateOutboundLoanRepaymentDto {
  @IsIn(OUTBOUND_LOAN_BORROWER_KINDS)
  borrowerKind!: OutboundLoanBorrowerKind;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerBusinessPartyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  borrowerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  projectId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "实际收款日期格式须为 YYYY-MM-DD" })
  receivedOn!: string;

  @IsIn(OUTBOUND_LOAN_FUNDING_CHANNELS)
  receiptChannel!: OutboundLoanFundingChannel;

  @IsIn(OUTBOUND_LOAN_ADD_OPENING_TREATMENTS)
  openingTreatment!: OutboundLoanAddOpeningTreatment;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  scopeKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalChannelLabel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedRegistrationId?: string;

  @IsOptional()
  @IsBoolean()
  thirdPartyPayerEnabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  actualPayerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  thirdPartyPayerBasis?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  evidenceReference!: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  evidenceFileId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  confirmationPassword?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  idempotencyKey!: string;
}

export class ConfirmOutboundLoanRepaymentDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reviewNote!: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  confirmationPassword?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedRegistrationId?: string;
}

export class ReturnOutboundLoanRepaymentDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  returnReason!: string;
}

export class ResubmitOutboundLoanRepaymentDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsIn(OUTBOUND_LOAN_BORROWER_KINDS)
  borrowerKind!: OutboundLoanBorrowerKind;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerBusinessPartyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  borrowerUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  borrowerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  projectId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "实际收款日期格式须为 YYYY-MM-DD" })
  receivedOn!: string;

  @IsIn(OUTBOUND_LOAN_FUNDING_CHANNELS)
  receiptChannel!: OutboundLoanFundingChannel;

  @IsIn(OUTBOUND_LOAN_ADD_OPENING_TREATMENTS)
  openingTreatment!: OutboundLoanAddOpeningTreatment;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  scopeKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalChannelLabel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedRegistrationId?: string;

  @IsOptional()
  @IsBoolean()
  thirdPartyPayerEnabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  actualPayerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  thirdPartyPayerBasis?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  evidenceReference!: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  evidenceFileId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class WithdrawOutboundLoanRepaymentDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class SaveOutboundLoanRepaymentDraftDto extends ResubmitOutboundLoanRepaymentDto {}

export class CancelOutboundLoanRepaymentDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  cancelReason?: string;
}

export class ReverseOutboundLoanRepaymentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  idempotencyKey!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  confirmationPassword!: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedRegistrationId?: string;
}

export class ListOutboundLoanRepaymentsQueryDto {
  @IsOptional()
  @IsIn(OUTBOUND_LOAN_SIX_STATE_LIST)
  status?: OutboundLoanSixState;

  @IsOptional()
  @IsIn(OUTBOUND_LOAN_FUNDING_CHANNELS)
  receiptChannel?: OutboundLoanFundingChannel;

  @IsOptional()
  @IsIn(OUTBOUND_LOAN_ADD_OPENING_TREATMENTS)
  openingTreatment?: OutboundLoanAddOpeningTreatment;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  scopeKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  counterpartyKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  includeReversed?: "true" | "false";
}

export class BorrowerRepaymentPreviewQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  counterpartyKey!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  amountYuan?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  excludeRepaymentId?: string;
}
