import { IsOptional, IsString, MaxLength } from "class-validator";
import {
  IsCanonicalMoneyText,
  IsMaxUnicodeTextLength,
  IsOptionalNonBlankText,
  IsRequiredText
} from "../../validation/static-field-validation";

export class PaymentExecutionOutboundLoanOffsetDto {
  @IsRequiredText({
    requiredMessage: "请选择要抵扣的对外出借借款人",
    typeMessage: "借款人归集键必须是文字",
    blankMessage: "借款人归集键不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 200, message: "借款人归集键长度超出限制" })
  counterpartyKey!: string;

  @IsOptional()
  @IsString({ message: "抵扣金额（元）必须是文字" })
  @MaxLength(40, { message: "抵扣金额（元）长度超出限制" })
  offsetAmountYuan?: string;

  @IsOptional()
  @IsCanonicalMoneyText({
    typeMessage: "抵扣金额（分）格式不正确",
    formatMessage: "抵扣金额（分）须为整数分"
  })
  offsetAmountCents?: string;

  @IsRequiredText({
    requiredMessage: "请填写合同实付抵扣说明",
    typeMessage: "合同实付抵扣说明必须是文字",
    blankMessage: "合同实付抵扣说明不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 500, message: "合同实付抵扣说明不能超过 500 个字" })
  offsetNote!: string;

  @IsOptionalNonBlankText({
    typeMessage: "跨名扣款依据必须是文字",
    blankMessage: "跨名扣款依据不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 1000, message: "跨名扣款依据不能超过 1000 个字" })
  crossPartyBasis?: string;

  @IsOptionalNonBlankText({
    typeMessage: "跨名扣款确认单文件编号必须是文字",
    blankMessage: "跨名扣款确认单文件编号不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 128, message: "跨名扣款确认单文件编号格式不正确" })
  crossPartyEvidenceFileId?: string;

  @IsOptional()
  @IsOptionalNonBlankText({
    typeMessage: "跨名抵扣确认密码必须是文字",
    blankMessage: "跨名抵扣确认密码不能为空白"
  })
  @MaxLength(200, { message: "跨名抵扣确认密码长度超出限制" })
  confirmationPassword?: string;
}
