import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import type { PrepareBankVerification } from "../contract-bank-verification.service";

export class PrepareBankVerificationDto implements PrepareBankVerification {
  @IsOptional()
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string | null;

  @IsString({ message: "企业主体标识必须是文本" })
  @MaxLength(128, { message: "企业主体标识超出长度限制" })
  companyEntityId!: string;

  @IsString({ message: "银行账号必须是文本" })
  @MaxLength(128, { message: "银行账号超出长度限制" })
  accountNumber!: string;

  @IsString({ message: "银行流水号必须是文本" })
  @MaxLength(200, { message: "银行流水号超出长度限制" })
  bankReference!: string;

  @IsIn(["inflow", "outflow"], { message: "资金流向只能为收入或支出" })
  direction!: "inflow" | "outflow";

  @IsString({ message: "核验金额必须是文本" })
  @MaxLength(64, { message: "核验金额超出长度限制" })
  amountCents!: string;

  @IsString({ message: "发生日期必须是文本" })
  @MaxLength(64, { message: "发生日期超出长度限制" })
  occurredAt!: string;

  @IsString({ message: "依据文件标识必须是文本" })
  @MaxLength(128, { message: "依据文件标识超出长度限制" })
  evidenceFileId!: string;

  @IsString({ message: "核验说明必须是文本" })
  @MaxLength(1000, { message: "核验说明超出长度限制" })
  reason!: string;

  @IsString({ message: "幂等键必须是文本" })
  @MaxLength(128, { message: "幂等键超出长度限制" })
  idempotencyKey!: string;

  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword!: string;
}

export class DecideBankVerificationDto {
  @IsIn(["confirm", "return"], { message: "审核决定只能为确认或退回" })
  decision!: "confirm" | "return";

  @IsOptional()
  @IsString({ message: "持有人依据文件标识必须是文本" })
  @MaxLength(128, { message: "持有人依据文件标识超出长度限制" })
  holderEvidenceFileId?: string;

  @IsOptional()
  @IsString({ message: "银行账号必须是文本" })
  @MaxLength(128, { message: "银行账号超出长度限制" })
  accountNumber?: string;

  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword!: string;
}

export class WithdrawBankVerificationDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须是文本" })
  @MaxLength(500, { message: "撤回原因不能超过 500 字" })
  reason?: string;
}

export class UpdateBankVerificationDraftDto {
  @IsOptional()
  @IsString({ message: "企业主体标识必须是文本" })
  @MaxLength(128, { message: "企业主体标识超出长度限制" })
  companyEntityId?: string;

  @IsOptional()
  @IsString({ message: "银行账号必须是文本" })
  @MaxLength(128, { message: "银行账号超出长度限制" })
  accountNumber?: string;

  @IsOptional()
  @IsString({ message: "银行流水号必须是文本" })
  @MaxLength(200, { message: "银行流水号超出长度限制" })
  bankReference?: string;

  @IsOptional()
  @IsIn(["inflow", "outflow"], { message: "资金流向只能为收入或支出" })
  direction?: "inflow" | "outflow";

  @IsOptional()
  @IsString({ message: "核验金额必须是文本" })
  @MaxLength(64, { message: "核验金额超出长度限制" })
  amountCents?: string;

  @IsOptional()
  @IsString({ message: "发生日期必须是文本" })
  @MaxLength(64, { message: "发生日期超出长度限制" })
  occurredAt?: string;

  @IsOptional()
  @IsString({ message: "依据文件标识必须是文本" })
  @MaxLength(128, { message: "依据文件标识超出长度限制" })
  evidenceFileId?: string;

  @IsOptional()
  @IsString({ message: "核验说明必须是文本" })
  @MaxLength(1000, { message: "核验说明超出长度限制" })
  reason?: string;
}

export class AbandonBankVerificationDto {
  @IsOptional()
  @IsString({ message: "放弃原因必须是文本" })
  @MaxLength(500, { message: "放弃原因不能超过 500 字" })
  reason?: string;
}
