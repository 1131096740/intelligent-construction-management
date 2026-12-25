import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength
} from "class-validator";
import {
  SIX_STATE_REVIEW_STATUSES,
  type SixStateReviewStatus
} from "../common/six-state-review-lifecycle";

const UUID_OR_ID_MAX = 128;

export class CreateLoanBilateralOffsetDto {
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  counterpartyKey!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "互抵日期格式须为 YYYY-MM-DD" })
  offsetOn?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  basisText!: string;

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

  @IsOptional()
  @IsString()
  @MaxLength(200)
  confirmationPassword?: string;
}

export class ConfirmLoanBilateralOffsetDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  confirmationPassword!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reviewNote?: string;
}

export class ReturnLoanBilateralOffsetDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  returnReason!: string;
}

export class WithdrawLoanBilateralOffsetDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ResubmitLoanBilateralOffsetDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  counterpartyKey?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  amountYuan!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "互抵日期格式须为 YYYY-MM-DD" })
  offsetOn?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  basisText!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  @IsOptional()
  @IsString()
  @MaxLength(UUID_OR_ID_MAX)
  evidenceFileId?: string;

  @IsOptional()
  @IsBoolean()
  keepExistingEvidenceFile?: boolean;
}

export class SaveLoanBilateralOffsetDraftDto extends ResubmitLoanBilateralOffsetDto {}

export class CancelLoanBilateralOffsetDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  cancelReason?: string;
}

export class ReverseLoanBilateralOffsetDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  confirmationPassword!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  idempotencyKey!: string;
}

export class ListLoanBilateralOffsetsQueryDto {
  @IsOptional()
  @IsIn(SIX_STATE_REVIEW_STATUSES)
  status?: SixStateReviewStatus;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  counterpartyKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  keyword?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  includeReversed?: "true" | "false";
}
