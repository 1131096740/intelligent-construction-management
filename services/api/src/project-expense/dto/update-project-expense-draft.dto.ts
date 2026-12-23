import { IsIn, IsOptional, IsString, ValidateIf } from "class-validator";
import {
  IsCanonicalMoneyText,
  IsOptionalNonBlankText
} from "../../validation/static-field-validation";

export class UpdateProjectExpenseDraftDto {
  @IsOptional()
  @IsString({ message: "预期项目支出版本格式不正确" })
  expectedExpenseUpdatedAt?: string;

  @IsOptionalNonBlankText({
    typeMessage: "付款事项必须是文字",
    blankMessage: "付款事项不能为空白"
  })
  paymentSubject?: string;

  @IsOptionalNonBlankText({
    typeMessage: "申请事由必须是文字",
    blankMessage: "申请事由不能为空白"
  })
  reason?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsCanonicalMoneyText({
    typeMessage: "申请金额格式不正确",
    formatMessage: "申请金额必须按分填写为正整数"
  })
  requestedAmountCents?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(["cash", "wechat", "alipay", "bank_transfer", "other"], {
    message: "付款方式不正确"
  })
  paymentMethod?: "cash" | "wechat" | "alipay" | "bank_transfer" | "other";

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString({ message: "收款方名称必须是文字" })
  counterpartyName?: string | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString({ message: "账户名称必须是文字" })
  counterpartyAccountName?: string | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString({ message: "开户银行必须是文字" })
  counterpartyBankName?: string | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString({ message: "银行账号必须是文字" })
  counterpartyBankAccount?: string | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString({ message: "附件编号必须是文字" })
  attachmentFileId?: string | null;
}
