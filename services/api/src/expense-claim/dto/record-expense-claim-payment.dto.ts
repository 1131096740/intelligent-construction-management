import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayNotEmpty,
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

@ValidatorConstraint({ name: "operationalSourceAllocationsMatchOpening", async: false })
class OperationalSourceAllocationsMatchOpening implements ValidatorConstraintInterface {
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

@ValidatorConstraint({ name: "operationalOpeningReasonRequired", async: false })
class OperationalOpeningReasonRequired implements ValidatorConstraintInterface {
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

class ExpenseClaimRegisteredAllocationDto {
  @IsUUID("4", { message: "请选择有效的资金来源" })
  sourceBatchId!: string;

  @IsCanonicalMoneyText({ typeMessage: "来源分摊金额格式不正确", formatMessage: "来源分摊金额须为大于 0 的整数分" })
  amountCents!: string;
}

class ExpenseClaimCashCostAllocationDto {
  @IsUUID("4", { message: "请选择有效的原确认费用明细" })
  costImpactId!: string;

  @IsCanonicalMoneyText({ typeMessage: "费用分摊金额格式不正确", formatMessage: "费用分摊金额须为大于 0 的整数分" })
  amountCents!: string;
}

class ExpenseClaimRegisteredFundingDto {
  @IsString({ message: "请选择登记资金账户" })
  @MinLength(1)
  @MaxLength(200)
  scopeKey!: string;

  @IsUUID("4", { message: "请重新选择有效的余额核对版本" })
  expectedRegistrationId!: string;

  @IsOptional()
  @IsIn(["not_included", "included_in_opening"], { message: "期初核对口径必须是未含期初或已含期初" })
  openingTreatment?: "not_included" | "included_in_opening";

  @Validate(OperationalOpeningReasonRequired)
  @ValidateIf((obj: ExpenseClaimRegisteredFundingDto, value) => obj.openingTreatment === "included_in_opening" || value !== undefined)
  @IsString({ message: "期初核对说明必须是文字" })
  @MaxLength(300, { message: "期初核对说明不能超过 300 个字符" })
  openingReason?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "核对依据必须是文字" })
  @MaxLength(300, { message: "核对依据不能超过 300 个字符" })
  openingEvidence?: string;

  @Validate(OperationalSourceAllocationsMatchOpening)
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray({ message: "请逐笔选择资金来源" })
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ExpenseClaimRegisteredAllocationDto)
  sourceAllocations?: ExpenseClaimRegisteredAllocationDto[];

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray({ message: "请逐笔填写现金支付的原确认费用明细" })
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ExpenseClaimCashCostAllocationDto)
  costAllocations?: ExpenseClaimCashCostAllocationDto[];
}

export class RecordExpenseClaimPaymentDto {
  @IsCanonicalMoneyText({ typeMessage: "补付金额格式不正确", formatMessage: "补付金额必须按分填写为大于 0 的整数" })
  amountCents!: string;

  @IsString({ message: "付款日期必须是文字" })
  paidAt!: string;

  @IsString({ message: "付款方式必须是文字" })
  @IsMaxUnicodeTextLength({ max: 100, message: "付款方式不能超过 100 个字符" })
  paymentMethod!: string;

  @IsString({ message: "付款凭证不能为空" })
  voucherFileId!: string;

  @IsString({ message: "当前密码必须是文字" })
  @IsMaxUnicodeTextLength({ max: 256, message: "当前密码格式不正确" })
  confirmationPassword!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "备注必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "备注不能超过 500 个字符" })
  note?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsObject({ message: "登记资金资料必须是对象" })
  @ValidateNested()
  @Type(() => ExpenseClaimRegisteredFundingDto)
  registeredFunding?: ExpenseClaimRegisteredFundingDto;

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
  @IsBoolean({ message: "作废剩余未付选项格式不正确" })
  voidRemainingAfterPayment?: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "作废剩余未付原因必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "作废剩余未付原因不能超过 500 个字" })
  voidRemainingReason?: string;
}

export class ReverseEmployeeLoanRepaymentDto {
  @IsString({ message: "更正原因必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "更正原因不能超过 500 个字符" })
  reason!: string;

  @IsString({ message: "当前密码必须是文字" })
  @IsMaxUnicodeTextLength({ max: 256, message: "当前密码格式不正确" })
  confirmationPassword!: string;
}

export class ReverseExpenseClaimPaymentExecutionDto {
  @IsString({ message: "冲销原因必须是文字" })
  @MinLength(1, { message: "请填写冲销原因" })
  @IsMaxUnicodeTextLength({ max: 500, message: "冲销原因不能超过 500 个字符" })
  reason!: string;

  @IsString({ message: "当前密码必须是文字" })
  @MinLength(1, { message: "请输入当前登录密码确认冲销" })
  @IsMaxUnicodeTextLength({ max: 256, message: "当前密码格式不正确" })
  confirmationPassword!: string;

  @IsOptional()
  @IsUUID("4", { message: "余额核对版本格式不正确" })
  expectedRegistrationId?: string;

  @IsOptional()
  @IsUUID("4", { message: "请求标识格式不正确，请刷新后重试" })
  idempotencyKey?: string;
}
