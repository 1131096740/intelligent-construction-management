import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { IsCanonicalMoneyText } from "../../validation/static-field-validation";

export class WithdrawProjectQuotaDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须是文本" })
  @MaxLength(500, { message: "撤回原因不能超过 500 个字符" })
  reason?: string;
}

export class AbandonProjectQuotaDto {
  @IsOptional()
  @IsString({ message: "放弃原因必须是文本" })
  @MaxLength(500, { message: "放弃原因不能超过 500 个字符" })
  reason?: string;
}

export class UpdateProjectFinancingQuotaDraftDto {
  @IsCanonicalMoneyText({
    typeMessage: "项目垫资额度金额格式不正确",
    formatMessage: "项目垫资额度金额必须是正整数分"
  })
  amountCents!: string;

  @IsString({ message: "项目垫资额度申请原因必填" })
  @MinLength(1, { message: "项目垫资额度申请原因必填" })
  @MaxLength(500, { message: "项目垫资额度申请原因不能超过 500 个字符" })
  reason!: string;

  @IsOptional()
  @IsString({ message: "项目垫资额度有效期格式不正确" })
  @MaxLength(64, { message: "项目垫资额度有效期格式不正确" })
  validUntil?: string | null;

  @IsOptional()
  @IsString({ message: "项目垫资额度附件格式不正确" })
  @MaxLength(128, { message: "项目垫资额度附件编号过长" })
  attachmentFileId?: string;
}

export class ResubmitProjectFinancingQuotaDto {
  @IsOptional()
  @IsCanonicalMoneyText({
    typeMessage: "项目垫资额度金额格式不正确",
    formatMessage: "项目垫资额度金额必须是正整数分"
  })
  amountCents?: string;

  @IsOptional()
  @IsString({ message: "项目垫资额度申请原因必须是文本" })
  @MaxLength(500, { message: "项目垫资额度申请原因不能超过 500 个字符" })
  reason?: string;

  @IsOptional()
  @IsString({ message: "项目垫资额度有效期格式不正确" })
  @MaxLength(64, { message: "项目垫资额度有效期格式不正确" })
  validUntil?: string | null;

  @IsOptional()
  @IsString({ message: "项目垫资额度附件格式不正确" })
  @MaxLength(128, { message: "项目垫资额度附件编号过长" })
  attachmentFileId?: string;
}

export class UpdateSettlementExceptionQuotaDraftDto {
  @IsOptional()
  @IsString({ message: "关联合同格式不正确" })
  @MaxLength(128, { message: "关联合同编号过长" })
  contractId?: string;

  @IsOptional()
  @IsCanonicalMoneyText({
    typeMessage: "结算例外额度金额格式不正确",
    formatMessage: "结算例外额度金额必须是正整数分"
  })
  amountCents?: string;

  @IsOptional()
  @IsString({ message: "结算例外额度申请原因必须是文本" })
  @MaxLength(500, { message: "结算例外额度申请原因不能超过 500 个字符" })
  reason?: string;

  @IsOptional()
  @IsString({ message: "结算例外额度有效期格式不正确" })
  @MaxLength(64, { message: "结算例外额度有效期格式不正确" })
  validUntil?: string;

  @IsOptional()
  @IsString({ message: "结算例外额度附件格式不正确" })
  @MaxLength(128, { message: "结算例外额度附件编号过长" })
  attachmentFileId?: string;
}

export class ResubmitSettlementExceptionQuotaDto extends UpdateSettlementExceptionQuotaDraftDto {}
