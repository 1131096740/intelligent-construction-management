import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsDateString, IsIn, IsISO8601, IsOptional, IsInt, Min, IsString, IsUUID, MaxLength, MinLength, ValidateIf, ValidateNested } from "class-validator";
import { BankFeeSourceAllocationInputDto } from "../../fund-account/bank-fee.dto";
import { IsCanonicalMoneyText } from "../../validation/static-field-validation";
import { PaymentExecutionOutboundLoanOffsetDto } from "./payment-outbound-loan-offset.dto";

class RegisteredPaymentSourceAllocationDto {
  @IsUUID("4", { message: "请选择有效的资金来源" }) sourceBatchId!: string;
  @IsCanonicalMoneyText({ typeMessage: "来源分摊金额格式不正确", formatMessage: "来源分摊金额须为整数分" }) amountCents!: string;
}

class RegisteredProjectAdvanceConfirmationDto {
  @IsCanonicalMoneyText({ typeMessage: "公司垫资差额格式不正确", formatMessage: "公司垫资差额须为整数分" }) amountCents!: string;
  @IsString() @MinLength(1) @MaxLength(500) reason!: string;
  @IsString() @MinLength(1) @MaxLength(1000) evidence!: string;
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(100) @ValidateNested({ each: true })
  @Type(() => RegisteredPaymentSourceAllocationDto) sourceAllocations!: RegisteredPaymentSourceAllocationDto[];
}

class ExistingRegisteredPaymentSourceDto {
  @IsIn(["contract_takeover_historical_payment", "historical_financial_takeover_row"]) type!: string;
  @IsUUID("4") id!: string;
  @IsInt() @Min(1) expectedVersion!: number;
  @IsString() @MinLength(64) @MaxLength(64) expectedFingerprint!: string;
}

class RegisteredContractHistoryConfirmationDto {
  @IsIn(["not_included", "included", "uncertain"], {message:"请选择本次实付与合同历史已付的核对结果"}) treatment!: "not_included" | "included" | "uncertain";
  @IsString({message:"合同历史核对版本格式不正确，请刷新资料"}) @MinLength(64,{message:"合同历史核对版本格式不正确，请刷新资料"}) @MaxLength(64,{message:"合同历史核对版本格式不正确，请刷新资料"}) expectedFingerprint!: string;
  @IsString({message:"请填写合同历史独立核对原因"}) @MinLength(1,{message:"请填写合同历史独立核对原因"}) @MaxLength(500,{message:"合同历史独立核对原因不能超过500字"}) reason!: string;
  @IsString({message:"请填写合同历史独立核对依据"}) @MinLength(1,{message:"请填写合同历史独立核对依据"}) @MaxLength(1000,{message:"合同历史独立核对依据不能超过1000字"}) evidence!: string;
}

export class RegisteredPaymentRecoveryProofDto {
  @IsOptional() @ValidateNested() @Type(() => RegisteredProjectAdvanceConfirmationDto)
  confirmedProjectAdvance?: RegisteredProjectAdvanceConfirmationDto;
  @IsOptional() @ValidateNested({message:"合同历史独立核对资料格式不正确"}) @Type(() => RegisteredContractHistoryConfirmationDto) contractHistoryConfirmation?: RegisteredContractHistoryConfirmationDto;
  @IsOptional() @ValidateNested() @Type(() => ExistingRegisteredPaymentSourceDto) existingSource?: ExistingRegisteredPaymentSourceDto;
  @IsUUID("4", { message: "付款登记请求格式不正确" }) idempotencyKey!: string;
  @IsISO8601({}, { message: "付款申请版本格式不正确" }) expectedPaymentUpdatedAt!: string;
  @IsCanonicalMoneyText({ typeMessage: "实付金额格式不正确", formatMessage: "实付金额须为整数分" }) amountCents!: string;
  @IsDateString({ strict: true }, { message: "付款日期格式不正确" }) paidAt!: string;
  @ValidateIf((obj: RegisteredPaymentRecoveryProofDto, value: unknown) => !obj.outboundLoanOffset || value !== undefined)
  @IsString() @MinLength(1) @MaxLength(200) scopeKey?: string;
  @ValidateIf((obj: RegisteredPaymentRecoveryProofDto, value: unknown) => !obj.outboundLoanOffset || value !== undefined)
  @IsUUID("4", { message: "请重新选择有效的余额核对版本" }) expectedRegistrationId?: string;
  @ValidateIf((obj: RegisteredPaymentRecoveryProofDto, value: unknown) => !obj.outboundLoanOffset || value !== undefined)
  @IsIn(["included", "not_included"], { message: "请先确认此次实付已含或未含期初；无法确认可保留填写" }) openingTreatment?: "included" | "not_included";
  @ValidateIf((obj: RegisteredPaymentRecoveryProofDto, value: unknown) => !obj.outboundLoanOffset || value !== undefined)
  @IsString() @MinLength(1) @MaxLength(500) openingReason?: string;
  @ValidateIf((obj: RegisteredPaymentRecoveryProofDto, value: unknown) => !obj.outboundLoanOffset || value !== undefined)
  @IsString() @MinLength(1) @MaxLength(1000) openingEvidence?: string;
  @ValidateIf((obj: RegisteredPaymentRecoveryProofDto, value: unknown) => !obj.outboundLoanOffset || value !== undefined)
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => RegisteredPaymentSourceAllocationDto) sourceAllocations?: RegisteredPaymentSourceAllocationDto[];
  @IsOptional() @IsString({ message: "随单银行手续费金额（分）格式不正确" }) @MaxLength(40, { message: "随单银行手续费金额（分）长度异常" }) bankFeeCents?: string;
  @IsOptional() @IsArray({ message: "手续费资金来源分摊须为明细数组" }) @ArrayMaxSize(200, { message: "手续费资金来源分摊最多支持两百条明细" }) @ValidateNested({ each: true, message: "手续费资金来源分摊明细格式不正确" }) @Type(() => BankFeeSourceAllocationInputDto) feeSourceAllocations?: BankFeeSourceAllocationInputDto[];
  @IsOptional() @IsString({ message: "财务主管代办原因必须是文字" }) @MaxLength(500, { message: "财务主管代办原因不能超过500字" }) directorProxyReason?: string;
  @IsOptional() @ValidateNested({ message: "合同实付抵扣对外出借参数格式不正确" }) @Type(() => PaymentExecutionOutboundLoanOffsetDto) outboundLoanOffset?: PaymentExecutionOutboundLoanOffsetDto;
}

export class RecordRegisteredPaymentExecutionDto extends RegisteredPaymentRecoveryProofDto {
  @IsString() @MinLength(1) @MaxLength(200) confirmationPassword!: string;
}
