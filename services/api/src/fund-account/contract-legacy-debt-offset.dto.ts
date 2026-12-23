import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min
} from "class-validator";
import {
  FUND_RECEIPT_STATUSES
} from "./fund-receipt-opening-policy";

export const CONTRACT_LEGACY_DEBT_OFFSET_STATUSES = [
  "draft",
  ...FUND_RECEIPT_STATUSES
] as const;
export type ContractLegacyDebtOffsetStatus =
  (typeof CONTRACT_LEGACY_DEBT_OFFSET_STATUSES)[number];

export const CONTRACT_LEGACY_DEBT_OFFSET_SOURCE_KINDS = [
  "inside_contract",
  "outside_contract"
] as const;
export type ContractLegacyDebtOffsetSourceKind =
  (typeof CONTRACT_LEGACY_DEBT_OFFSET_SOURCE_KINDS)[number];

export class LegacyDebtOffsetOptionsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  projectId?: string;
}

export class ListContractLegacyDebtOffsetsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  projectId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  contractId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  affiliateContractFactId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  supplierName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  legacyProjectName?: string;

  @IsOptional()
  @IsIn(CONTRACT_LEGACY_DEBT_OFFSET_STATUSES)
  status?: ContractLegacyDebtOffsetStatus;

  @IsOptional()
  @IsIn(["true", "false"])
  includeReversed?: "true" | "false";
}

export class ContractLegacyDebtOffsetSummaryQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  contractId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  affiliateContractFactId?: string;
}

export class CreateContractLegacyDebtOffsetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  projectId!: string;

  @IsIn(CONTRACT_LEGACY_DEBT_OFFSET_SOURCE_KINDS)
  sourceKind!: ContractLegacyDebtOffsetSourceKind;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  contractId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  affiliateContractFactId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  linkedCompanyEntityId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  supplierName?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  legacyProjectName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "核销发生日期格式需为 YYYY-MM-DD"
  })
  occurredOn!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  evidenceReference!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  evidenceFileId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  confirmationPassword?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  idempotencyKey!: string;
}

export class ResubmitContractLegacyDebtOffsetDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  projectId!: string;

  @IsIn(CONTRACT_LEGACY_DEBT_OFFSET_SOURCE_KINDS)
  sourceKind!: ContractLegacyDebtOffsetSourceKind;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  contractId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  affiliateContractFactId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  linkedCompanyEntityId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  supplierName?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  legacyProjectName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "核销发生日期格式需为 YYYY-MM-DD"
  })
  occurredOn!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  evidenceReference!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  evidenceFileId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

export class ConfirmContractLegacyDebtOffsetDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reviewNote!: string;
}

export class ReturnContractLegacyDebtOffsetDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  returnReason!: string;
}

export class WithdrawContractLegacyDebtOffsetDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdateContractLegacyDebtOffsetDraftDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  projectId!: string;

  @IsIn(CONTRACT_LEGACY_DEBT_OFFSET_SOURCE_KINDS)
  sourceKind!: ContractLegacyDebtOffsetSourceKind;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  contractId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  affiliateContractFactId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  linkedCompanyEntityId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  supplierName?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  legacyProjectName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "核销发生日期格式需为 YYYY-MM-DD"
  })
  occurredOn!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  evidenceReference!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  evidenceFileId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

export class CancelContractLegacyDebtOffsetDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  cancelReason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ReverseContractLegacyDebtOffsetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reversalReason!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  confirmationPassword!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  idempotencyKey!: string;
}
