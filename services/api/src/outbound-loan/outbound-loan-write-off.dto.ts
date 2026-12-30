import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength
} from "class-validator";
import {
  OUTBOUND_LOAN_ORIGIN_KINDS,
  type OutboundLoanOriginKind
} from "@jiangkong/shared-domain";

export const OUTBOUND_LOAN_WRITE_OFF_STATUS_LIST = [
  "draft",
  "abandoned",
  "approval_pending",
  "approved",
  "rejected",
  "withdrawn"
] as const;

export type OutboundLoanWriteOffRecordStatus =
  (typeof OUTBOUND_LOAN_WRITE_OFF_STATUS_LIST)[number];

export const OUTBOUND_LOAN_WRITE_OFF_ACTIONS = [
  "approve",
  "reject",
  "withdraw",
  "return_to_previous",
  "reject_previous"
] as const;
export type OutboundLoanWriteOffAction = (typeof OUTBOUND_LOAN_WRITE_OFF_ACTIONS)[number];

const UUID_OR_ID_MAX = 128;

export class CreateOutboundLoanWriteOffDto {
  @IsString()
  @MinLength(1)
  @MaxLength(UUID_OR_ID_MAX)
  outboundLoanId!: string;

  @IsIn(OUTBOUND_LOAN_ORIGIN_KINDS)
  originKind!: OutboundLoanOriginKind;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  outboundLoanDisbursementId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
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

export class ActOutboundLoanWriteOffDto {
  @IsIn(OUTBOUND_LOAN_WRITE_OFF_ACTIONS)
  action!: OutboundLoanWriteOffAction;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  expectedApprovalInstanceId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  expectedApprovalUpdatedAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  nodeIndex?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  confirmationPassword?: string;
}

export class UpdateOutboundLoanWriteOffDraftDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  expectedUpdatedAt?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(UUID_OR_ID_MAX)
  outboundLoanId?: string;

  @IsOptional()
  @IsIn(OUTBOUND_LOAN_ORIGIN_KINDS)
  originKind?: OutboundLoanOriginKind;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  outboundLoanDisbursementId?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  evidenceFileId?: string | null;
}

export class ResubmitOutboundLoanWriteOffDto extends UpdateOutboundLoanWriteOffDraftDto {}

export class AbandonOutboundLoanWriteOffDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  expectedUpdatedAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class ListOutboundLoanWriteOffsQueryDto {
  @IsOptional()
  @IsIn(OUTBOUND_LOAN_WRITE_OFF_STATUS_LIST)
  status?: OutboundLoanWriteOffRecordStatus;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  outboundLoanId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  counterpartyKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  projectId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  keyword?: string;
}
