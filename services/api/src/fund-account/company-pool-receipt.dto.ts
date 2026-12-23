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
  FUND_RECEIPT_OPENING_TREATMENTS,
  FUND_RECEIPT_STATUSES,
  type FundReceiptOpeningTreatment
} from "./fund-receipt-opening-policy";

export const COMPANY_POOL_RECEIPT_STATUSES = [
  "draft",
  ...FUND_RECEIPT_STATUSES
] as const;

export type CompanyPoolReceiptStatus =
  (typeof COMPANY_POOL_RECEIPT_STATUSES)[number];

export const COMPANY_POOL_RECEIPT_CATEGORIES = [
  "legacy_project_collection",
  "company_pool_injection",
  "other_pool_receipt"
] as const;

export type CompanyPoolReceiptCategory =
  (typeof COMPANY_POOL_RECEIPT_CATEGORIES)[number];

export const COMPANY_POOL_RECEIPT_CATEGORY_LABELS: Readonly<
  Record<CompanyPoolReceiptCategory, string>
> = {
  legacy_project_collection: "系统外老项目回款",
  company_pool_injection: "公司自有统筹注入",
  other_pool_receipt: "其他统筹资金"
};

export function companyPoolReceiptCategoryLabel(value: string): string {
  return (
    COMPANY_POOL_RECEIPT_CATEGORY_LABELS[
      value as CompanyPoolReceiptCategory
    ] ?? value
  );
}

export class ListCompanyPoolReceiptsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  scopeKey?: string;

  @IsOptional()
  @IsIn(COMPANY_POOL_RECEIPT_STATUSES)
  status?: CompanyPoolReceiptStatus;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS)
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsOptional()
  @IsIn(COMPANY_POOL_RECEIPT_CATEGORIES)
  receiptCategory?: CompanyPoolReceiptCategory;

  @IsOptional()
  @IsIn(["true", "false"])
  includeReversed?: "true" | "false";
}

export class RegisterCompanyPoolReceiptDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  scopeKey!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  expectedRegistrationId?: string;

  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS)
  openingTreatment!: FundReceiptOpeningTreatment;

  @IsIn(COMPANY_POOL_RECEIPT_CATEGORIES)
  receiptCategory!: CompanyPoolReceiptCategory;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  sourceLabel!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  payerName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "实际到账日期格式需为 YYYY-MM-DD"
  })
  receivedOn!: string;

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

export class WithdrawCompanyPoolReceiptDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class UpdateCompanyPoolReceiptDraftDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  scopeKey!: string;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS)
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsIn(COMPANY_POOL_RECEIPT_CATEGORIES)
  receiptCategory!: CompanyPoolReceiptCategory;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  sourceLabel!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  payerName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "实际到账日期格式需为 YYYY-MM-DD"
  })
  receivedOn!: string;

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

export class ResubmitCompanyPoolReceiptDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  scopeKey!: string;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS)
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsIn(COMPANY_POOL_RECEIPT_CATEGORIES)
  receiptCategory!: CompanyPoolReceiptCategory;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  sourceLabel!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  payerName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "实际到账日期格式需为 YYYY-MM-DD"
  })
  receivedOn!: string;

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

export class ConfirmCompanyPoolReceiptDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reviewNote!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  expectedRegistrationId?: string;
}

export class ReturnCompanyPoolReceiptDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  returnReason!: string;
}

export class CancelCompanyPoolReceiptDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  cancelReason?: string | null;
}

export class ReverseCompanyPoolReceiptDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  expectedRegistrationId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  confirmationPassword!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  idempotencyKey!: string;
}
