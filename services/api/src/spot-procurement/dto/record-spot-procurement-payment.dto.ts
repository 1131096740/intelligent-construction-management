import {
  ArrayMaxSize, IsArray, IsBoolean, Validate, ValidateIf, ValidateNested,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface
} from "class-validator";
import { Type } from "class-transformer";
import {
  SPOT_PROCUREMENT_PAYMENT_METHODS,
  type SpotProcurementPaymentMethod
} from "@jiangkong/shared-domain";
import { BankFeeSourceAllocationInputDto } from "../../fund-account/bank-fee.dto";
import {
  IsCanonicalMoneyText,
  IsRequiredText
} from "../../validation/static-field-validation";

@ValidatorConstraint({ name: "spotSourceAllocationsMatchOpening", async: false })
class SpotSourceAllocationsMatchOpening implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments) {
    const obj = args.object as { openingTreatment?: string; autoAllocateSources?: boolean };
    if (obj.openingTreatment === "included_in_opening") {
      return value === undefined || (Array.isArray(value) && value.length === 0);
    }
    if (obj.autoAllocateSources === true) {
      return value === undefined || (Array.isArray(value) && value.length === 0);
    }
    if (value === undefined) {
      return true;
    }
    if (!Array.isArray(value)) return false;
    return value.length > 0;
  }

  defaultMessage(args: ValidationArguments) {
    const obj = args.object as { openingTreatment?: string; autoAllocateSources?: boolean };
    if (obj.openingTreatment === "included_in_opening") {
      return "已含在当前核对余额内的历史付款不能填写资金来源扣减分摊";
    }
    if (obj.autoAllocateSources === true) {
      return "开启自动分配资金来源时不能同时手工指定来源分摊";
    }
    return "请至少选择一个资金来源";
  }
}

@ValidatorConstraint({ name: "spotOpeningReasonRequired", async: false })
class SpotOpeningReasonRequired implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments) {
    const obj = args.object as { openingTreatment?: string };
    if (obj.openingTreatment === "included_in_opening") {
      return typeof value === "string" && value.trim().length > 0;
    }
    return value === undefined || value === null || (typeof value === "string" && value.trim().length === 0);
  }

  defaultMessage(args: ValidationArguments) {
    const obj = args.object as { openingTreatment?: string };
    return obj.openingTreatment === "included_in_opening"
      ? "请填写已含在当前核对余额内的核对说明"
      : "非已含期初付款无需填写期初核对说明";
  }
}

class SpotRegisteredSourceDto {
  @IsString() @MaxLength(128) sourceBatchId!: string;
  @IsCanonicalMoneyText({ typeMessage: "资金来源金额格式不正确", formatMessage: "资金来源金额须按整数分填写" })
  amountCents!: string;
}

class SpotRegisteredFundingDto {
  @IsString() @MaxLength(200) scopeKey!: string;
  @IsString() @MaxLength(128) expectedRegistrationId!: string;

  @IsOptional()
  @IsIn(["not_included", "included_in_opening"], { message: "期初核对口径必须是未含期初或已含期初" })
  openingTreatment?: "not_included" | "included_in_opening";

  @Validate(SpotOpeningReasonRequired)
  @ValidateIf((obj: SpotRegisteredFundingDto, value) => obj.openingTreatment === "included_in_opening" || value !== undefined)
  @IsString({ message: "期初核对说明必须是文字" })
  @MaxLength(300, { message: "期初核对说明不能超过 300 个字符" })
  openingReason?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "核对依据必须是文字" })
  @MaxLength(300, { message: "核对依据不能超过 300 个字符" })
  openingEvidence?: string;

  @Validate(SpotSourceAllocationsMatchOpening)
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true })
  @Type(() => SpotRegisteredSourceDto) sourceAllocations?: SpotRegisteredSourceDto[];

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;
}

export class RecordSpotProcurementPaymentDto {
  @IsOptional() @ValidateNested() @Type(() => SpotRegisteredFundingDto)
  registeredFunding?: SpotRegisteredFundingDto;

  @IsCanonicalMoneyText({
    typeMessage: "实付金额格式不正确",
    formatMessage: "实付金额必须按分填写为 0 或更大的整数"
  })
  amountCents!: string;

  @IsDateString({ strict: true }, { message: "实付日期格式不正确" })
  paidAt!: string;

  @IsIn(SPOT_PROCUREMENT_PAYMENT_METHODS, {
    message: "实际付款方式不正确"
  })
  paymentMethod!: SpotProcurementPaymentMethod;

  @IsOptional()
  @IsRequiredText({
    requiredMessage: "付款凭证不能为空",
    typeMessage: "付款凭证编号必须是文字",
    blankMessage: "付款凭证不能为空白"
  })
  @MaxLength(128, { message: "付款凭证编号不能超过 128 个字符" })
  voucherFileId?: string;

  @IsOptional()
  @IsArray({ message: "付款凭证必须是文件编号数组" })
  @IsString({ each: true, message: "付款凭证编号必须是文字" })
  @MaxLength(128, {
    each: true,
    message: "付款凭证编号不能超过 128 个字符"
  })
  voucherFileIds?: string[];

  @IsOptional()
  @IsRequiredText({
    requiredMessage: "付款渠道编号不能为空",
    typeMessage: "付款渠道编号必须是文字",
    blankMessage: "付款渠道编号不能为空白"
  })
  @MaxLength(128, { message: "付款渠道编号不能超过 128 个字符" })
  paymentChannelId?: string;

  @IsRequiredText({
    requiredMessage: "幂等键不能为空",
    typeMessage: "幂等键必须是文字",
    blankMessage: "幂等键不能为空白"
  })
  @MaxLength(128, { message: "幂等键不能超过 128 个字符" })
  idempotencyKey!: string;

  @IsRequiredText({
    requiredMessage: "请输入当前登录密码",
    typeMessage: "当前登录密码必须是文字",
    blankMessage: "请输入当前登录密码"
  })
  @MaxLength(256, { message: "当前密码不能超过 256 个字符" })
  confirmationPassword!: string;

  @IsOptional()
  @IsString({ message: "随单银行手续费金额（分）格式不正确" })
  @MaxLength(40, { message: "随单银行手续费金额（分）长度异常" })
  bankFeeCents?: string;

  @IsOptional()
  @IsArray({ message: "手续费资金来源分摊须为明细数组" })
  @ArrayMaxSize(200, { message: "手续费资金来源分摊最多支持两百条明细" })
  @ValidateNested({ each: true, message: "手续费资金来源分摊明细格式不正确" })
  @Type(() => BankFeeSourceAllocationInputDto)
  feeSourceAllocations?: BankFeeSourceAllocationInputDto[];

  @IsOptional()
  @IsString({ message: "财务主管代办原因必须是文字" })
  @MaxLength(500, { message: "财务主管代办原因不能超过 500 个字" })
  directorProxyReason?: string;

  @IsOptional()
  @IsBoolean({ message: "作废剩余未付选项格式不正确" })
  voidRemainingAfterPayment?: boolean;

  @IsOptional()
  @IsString({ message: "作废剩余未付原因必须是文字" })
  @MaxLength(500, { message: "作废剩余未付原因不能超过 500 个字" })
  voidRemainingReason?: string;
}
