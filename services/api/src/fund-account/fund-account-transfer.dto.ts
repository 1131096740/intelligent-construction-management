import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, ValidateNested } from "class-validator";
import { BankFeeSourceAllocationInputDto } from "./bank-fee.dto";
import { FUND_ACCOUNT_TRANSFER_ACTIONS, type FundAccountTransferAction } from "./fund-account-transfer-state";

export class FundAccountTransferLineDto {
  @IsUUID("4", { message: "资金来源已变化，请刷新后重新选择" }) sourceBatchId!: string;
  @IsString({ message: "请填写该来源的转款金额" }) amountYuan!: string;
}

export class RegisterFundAccountTransferDto {
  @IsString() @MaxLength(200) sourceScopeKey!: string;
  @IsString() @MaxLength(200) destinationScopeKey!: string;
  @IsUUID("4") expectedRegistrationId!: string;
  @IsUUID("4") idempotencyKey!: string;
  @IsString() transferredOn!: string;
  @IsString() @MaxLength(1000) evidenceReference!: string;
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(100)
  @ValidateNested({ each: true }) @Type(() => FundAccountTransferLineDto)
  lines!: FundAccountTransferLineDto[];
  @IsOptional() @IsString({ message: "随单银行手续费金额（分）格式不正确" }) @MaxLength(40, { message: "随单银行手续费金额（分）长度异常" }) bankFeeCents?: string;
  @IsOptional() @IsArray({ message: "手续费资金来源分摊须为明细数组" }) @ArrayMaxSize(200, { message: "手续费资金来源分摊最多支持两百条明细" }) @ValidateNested({ each: true, message: "手续费资金来源分摊明细格式不正确" }) @Type(() => BankFeeSourceAllocationInputDto) feeSourceAllocations?: BankFeeSourceAllocationInputDto[];
}

export class ActOnFundAccountTransferDto {
  @IsUUID("4") idempotencyKey!: string;
  @IsInt() @Min(1) expectedRevision!: number;
  @IsIn(FUND_ACCOUNT_TRANSFER_ACTIONS) action!: FundAccountTransferAction;
  @IsOptional() @IsString() @MaxLength(1000) evidenceReference?: string;
  @IsOptional() @IsString() transferredOn?: string;
  @IsOptional() @IsArray() @ArrayNotEmpty() @ArrayMaxSize(100)
  @ValidateNested({ each: true }) @Type(() => FundAccountTransferLineDto)
  lines?: FundAccountTransferLineDto[];
}
