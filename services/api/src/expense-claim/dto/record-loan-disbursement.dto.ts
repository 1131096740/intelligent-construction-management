import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  Validate,
  ValidateIf,
  ValidateNested,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface
} from "class-validator";
import { BankFeeSourceAllocationInputDto } from "../../fund-account/bank-fee.dto";
import { IsCanonicalMoneyText, IsMaxUnicodeTextLength } from "../../validation/static-field-validation";

@ValidatorConstraint({ name: "loanSourceAllocationsMatchOpening", async: false })
class LoanSourceAllocationsMatchOpening implements ValidatorConstraintInterface {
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
      return "已含在当前核对余额内的历史放款不能填写资金来源扣减分摊";
    }
    if (obj.autoAllocateSources === true) {
      return "开启自动分配资金来源时不能同时手工指定来源分摊";
    }
    return "请至少选择一个放款资金来源";
  }
}

@ValidatorConstraint({ name: "loanOpeningReasonRequired", async: false })
class LoanOpeningReasonRequired implements ValidatorConstraintInterface {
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
      : "非已含期初放款无需填写期初核对说明";
  }
}

class LoanDisbursementSourceAllocationDto {
  @IsUUID("4", { message: "请选择有效的资金来源" })
  sourceBatchId!: string;

  @IsCanonicalMoneyText({ typeMessage: "来源分摊金额格式不正确", formatMessage: "来源分摊金额须为大于 0 的整数分" })
  amountCents!: string;
}

class LoanDisbursementRegisteredFundingDto {
  @IsString({ message: "请选择放款资金账户" })
  @MinLength(1)
  @MaxLength(200)
  scopeKey!: string;

  @IsUUID("4", { message: "请重新选择有效的余额核对版本" })
  expectedRegistrationId!: string;

  @IsOptional()
  @IsIn(["not_included", "included_in_opening"], { message: "期初核对口径必须是未含期初或已含期初" })
  openingTreatment?: "not_included" | "included_in_opening";

  @Validate(LoanOpeningReasonRequired)
  @ValidateIf((obj: LoanDisbursementRegisteredFundingDto, value) => obj.openingTreatment === "included_in_opening" || value !== undefined)
  @IsString({ message: "期初核对说明必须是文字" })
  @MaxLength(300, { message: "期初核对说明不能超过 300 个字符" })
  openingReason?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "核对依据必须是文字" })
  @MaxLength(300, { message: "核对依据不能超过 300 个字符" })
  openingEvidence?: string;

  @Validate(LoanSourceAllocationsMatchOpening)
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray({ message: "请逐笔选择放款资金来源" })
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => LoanDisbursementSourceAllocationDto)
  sourceAllocations?: LoanDisbursementSourceAllocationDto[];

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;
}

export class RecordLoanDisbursementDto {
  @IsCanonicalMoneyText({ typeMessage: "放款金额格式不正确", formatMessage: "放款金额必须按分填写为大于 0 的整数" })
  amountCents!: string;

  @IsString({ message: "放款日期必须是文字" })
  paidAt!: string;

  @IsString({ message: "放款方式必须是文字" })
  @IsMaxUnicodeTextLength({ max: 100, message: "放款方式不能超过 100 个字符" })
  paymentMethod!: string;

  @IsString({ message: "放款凭证不能为空" })
  voucherFileId!: string;

  @IsString({ message: "当前密码必须是文字" })
  @IsMaxUnicodeTextLength({ max: 256, message: "当前密码格式不正确" })
  confirmationPassword!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "备注必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "备注不能超过 500 个字符" })
  note?: string;

  @IsObject({ message: "放款资金账户信息必填" })
  @ValidateNested()
  @Type(() => LoanDisbursementRegisteredFundingDto)
  registeredFunding!: LoanDisbursementRegisteredFundingDto;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "随单银行手续费金额（分）格式不正确" })
  @MaxLength(40, { message: "随单银行手续费金额（分）长度异常" })
  bankFeeCents?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray({ message: "手续费资金来源分摊须为明细数组" })
  @ArrayMaxSize(200, { message: "手续费资金来源分摊最多支持两百条明细" })
  @ValidateNested({ each: true, message: "手续费资金来源分摊明细格式不正确" })
  @Type(() => BankFeeSourceAllocationInputDto)
  feeSourceAllocations?: BankFeeSourceAllocationInputDto[];

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "财务主管代办原因必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "财务主管代办原因不能超过 500 个字" })
  directorProxyReason?: string;

  @IsOptional()
  @IsBoolean({ message: "作废剩余未放款额度选项格式不正确" })
  voidRemainingAfterPayment?: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "作废剩余未放款原因必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "作废剩余未放款原因不能超过 500 个字" })
  voidRemainingReason?: string;
}
