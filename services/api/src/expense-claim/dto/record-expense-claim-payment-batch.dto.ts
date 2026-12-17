import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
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
  ValidateIf,
  ValidateNested
} from "class-validator";
import { BankFeeSourceAllocationInputDto } from "../../fund-account/bank-fee.dto";
import { IsCanonicalMoneyText, IsMaxUnicodeTextLength } from "../../validation/static-field-validation";

export class PreviewExpenseClaimPaymentBatchDto {
  @IsArray({ message: "请选择需要合并实付的费用报销单" })
  @ArrayMinSize(2, { message: "合并实付至少需要选择 2 张报销单" })
  @ArrayMaxSize(50, { message: "单次合并实付最多支持 50 张报销单" })
  @IsUUID("4", { each: true, message: "所选报销单标识格式不正确" })
  claimIds!: string[];

  @IsOptional()
  @IsString({ message: "资金账户范围标识必须是文字" })
  @MinLength(1, { message: "资金账户范围标识不能为空" })
  @MaxLength(200, { message: "资金账户范围标识过长" })
  scopeKey?: string;

  @IsOptional()
  @IsUUID("4", { message: "余额核对版本标识格式不正确" })
  expectedRegistrationId?: string;

  @IsOptional()
  @IsString({ message: "幂等键必须是文字" })
  @MinLength(1, { message: "幂等键不能为空" })
  @MaxLength(200, { message: "幂等键长度不能超过 200" })
  idempotencyKey?: string;
}

export class ExpenseClaimBatchSourceAllocationDto {
  @IsUUID("4", { message: "请选择有效的资金来源" })
  sourceBatchId!: string;

  @IsCanonicalMoneyText({
    typeMessage: "来源分摊金额格式不正确",
    formatMessage: "来源分摊金额须为大于 0 的整数分"
  })
  amountCents!: string;
}

export class ExpenseClaimBatchCostAllocationDto {
  @IsUUID("4", { message: "请选择有效的原确认费用明细" })
  costImpactId!: string;

  @IsCanonicalMoneyText({
    typeMessage: "费用分摊金额格式不正确",
    formatMessage: "费用分摊金额须为大于 0 的整数分"
  })
  amountCents!: string;
}

export class RecordExpenseClaimPaymentBatchItemDto {
  @IsUUID("4", { message: "请选择有效的费用报销单" })
  expenseClaimId!: string;

  @IsCanonicalMoneyText({
    typeMessage: "实付金额格式不正确",
    formatMessage: "实付金额必须按分填写为大于 0 的整数"
  })
  amountCents!: string;

  @IsOptional()
  @IsCanonicalMoneyText({
    typeMessage: "预期剩余待付金额格式不正确",
    formatMessage: "预期剩余待付金额必须按分填写为大于 0 的整数"
  })
  expectedRemainingCents?: string;

  @IsOptional()
  @IsArray({ message: "请逐笔选择资金来源" })
  @ArrayMaxSize(100, { message: "单张报销单资金来源不能超过 100 笔" })
  @ValidateNested({ each: true })
  @Type(() => ExpenseClaimBatchSourceAllocationDto)
  sourceAllocations?: ExpenseClaimBatchSourceAllocationDto[];

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray({ message: "请逐笔填写现金支付的原确认费用明细" })
  @ArrayNotEmpty({ message: "公共现金费用分摊不能为空数组" })
  @ArrayMaxSize(100, { message: "单张报销单现金费用分摊不能超过 100 笔" })
  @ValidateNested({ each: true })
  @Type(() => ExpenseClaimBatchCostAllocationDto)
  costAllocations?: ExpenseClaimBatchCostAllocationDto[];
}

export class ExpenseClaimBatchRegisteredFundingDto {
  @IsString({ message: "请选择登记资金账户" })
  @MinLength(1, { message: "请选择登记资金账户" })
  @MaxLength(200, { message: "资金账户范围标识过长" })
  scopeKey!: string;

  @IsUUID("4", { message: "请重新选择有效的余额核对版本" })
  expectedRegistrationId!: string;

  @IsOptional()
  @IsIn(["not_included", "included_in_opening"], {
    message: "期初核对口径必须是 not_included 或 included_in_opening"
  })
  openingTreatment?: "not_included" | "included_in_opening";

  @ValidateIf((obj: ExpenseClaimBatchRegisteredFundingDto, value) =>
    obj.openingTreatment === "included_in_opening" || value !== undefined
  )
  @IsString({ message: "期初核对说明必须是文字" })
  @MaxLength(300, { message: "期初核对说明不能超过 300 个字符" })
  openingReason?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "核对依据必须是文字" })
  @MaxLength(300, { message: "核对依据不能超过 300 个字符" })
  openingEvidence?: string;

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;
}

export class RecordExpenseClaimPaymentBatchDto {
  @IsString({ message: "合并实付幂等键必填" })
  @MinLength(1, { message: "合并实付幂等键不能为空" })
  @MaxLength(200, { message: "合并实付幂等键过长" })
  idempotencyKey!: string;

  @IsString({ message: "付款日期必须是文字" })
  paidAt!: string;

  @IsString({ message: "付款方式必须是文字" })
  @IsMaxUnicodeTextLength({ max: 100, message: "付款方式不能超过 100 个字符" })
  paymentMethod!: string;

  @IsString({ message: "共同付款凭证不能为空" })
  @MinLength(1, { message: "共同付款凭证不能为空" })
  @MaxLength(128, { message: "共同付款凭证标识过长" })
  voucherFileId!: string;

  @IsString({ message: "当前密码必须是文字" })
  @IsMaxUnicodeTextLength({ max: 256, message: "当前密码格式不正确" })
  confirmationPassword!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "备注必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "备注不能超过 500 个字符" })
  note?: string;

  @IsObject({ message: "登记资金资料必须是对象" })
  @ValidateNested()
  @Type(() => ExpenseClaimBatchRegisteredFundingDto)
  registeredFunding!: ExpenseClaimBatchRegisteredFundingDto;

  @IsArray({ message: "请选择需要合并实付的报销单明细" })
  @ArrayMinSize(2, { message: "合并实付至少需要选择 2 张报销单" })
  @ArrayMaxSize(50, { message: "单次合并实付最多支持 50 张报销单" })
  @ValidateNested({ each: true })
  @Type(() => RecordExpenseClaimPaymentBatchItemDto)
  items!: RecordExpenseClaimPaymentBatchItemDto[];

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
}
