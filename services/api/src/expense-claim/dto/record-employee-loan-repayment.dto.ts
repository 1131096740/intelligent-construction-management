import { IsString, IsUUID, MaxLength, MinLength, ValidateIf } from "class-validator";
import { IsCanonicalMoneyText, IsMaxUnicodeTextLength } from "../../validation/static-field-validation";

export class RecordEmployeeLoanRepaymentDto {
  @IsCanonicalMoneyText({ typeMessage: "退还金额格式不正确", formatMessage: "退还金额必须按分填写为大于 0 的整数" })
  amountCents!: string;

  @IsString({ message: "退还日期必须是文字" })
  repaidAt!: string;

  @IsString({ message: "退还方式必须是文字" })
  @IsMaxUnicodeTextLength({ max: 100, message: "退还方式不能超过 100 个字符" })
  paymentMethod!: string;

  @IsString({ message: "收款凭据不能为空" })
  voucherFileId!: string;

  @IsString({ message: "请选择实际收款的资金账户" })
  @MinLength(1)
  @MaxLength(200)
  accountScopeKey!: string;

  @IsUUID("4", { message: "请刷新页面后核对最新账户余额版本" })
  expectedRegistrationId!: string;

  @IsString({ message: "当前密码必须是文字" })
  @IsMaxUnicodeTextLength({ max: 256, message: "当前密码格式不正确" })
  confirmationPassword!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "备注必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "备注不能超过 500 个字符" })
  note?: string;
}

export class ConfirmEmployeeLoanRepaymentDto {
  @IsString({ message: "当前密码必须是文字" })
  @IsMaxUnicodeTextLength({ max: 256, message: "当前密码格式不正确" })
  confirmationPassword!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "确认说明必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "确认说明不能超过 500 个字符" })
  confirmationNote?: string;
}
