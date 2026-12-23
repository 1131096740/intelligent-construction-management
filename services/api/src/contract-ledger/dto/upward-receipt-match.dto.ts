import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import type { PrepareReceiptMatch } from "../upward-receipt-match.service";

export class PrepareReceiptMatchDto implements PrepareReceiptMatch {
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId!: string;

  @IsString({ message: "收款事实标识必须是文本" })
  @MaxLength(128, { message: "收款事实标识超出长度限制" })
  receiptFactId!: string;

  @IsString({ message: "结算台账标识必须是文本" })
  @MaxLength(128, { message: "结算台账标识超出长度限制" })
  settlementLedgerId!: string;

  @IsOptional()
  @IsString({ message: "原匹配记录标识必须是文本" })
  @MaxLength(128, { message: "原匹配记录标识超出长度限制" })
  originalId?: string;

  @IsString({ message: "匹配金额必须是文本" })
  @MaxLength(64, { message: "匹配金额超出长度限制" })
  amountCents!: string;

  @IsString({ message: "发生日期必须是文本" })
  @MaxLength(64, { message: "发生日期超出长度限制" })
  occurredAt!: string;

  @IsString({ message: "匹配说明必须是文本" })
  @MaxLength(1000, { message: "匹配说明超出长度限制" })
  reason!: string;

  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword!: string;

  @IsString({ message: "幂等键必须是文本" })
  @MaxLength(128, { message: "幂等键超出长度限制" })
  idempotencyKey!: string;
}

export class DecideReceiptMatchDto {
  @IsIn(["confirm", "return"], { message: "审核决定只能为确认或退回" })
  decision!: "confirm" | "return";

  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword!: string;
}

export class WithdrawReceiptMatchDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须是文本" })
  @MaxLength(500, { message: "撤回原因不能超过 500 字" })
  reason?: string;
}

export class UpdateReceiptMatchDraftDto {
  @IsOptional()
  @IsString({ message: "收款事实标识必须是文本" })
  @MaxLength(128, { message: "收款事实标识超出长度限制" })
  receiptFactId?: string;

  @IsOptional()
  @IsString({ message: "结算台账标识必须是文本" })
  @MaxLength(128, { message: "结算台账标识超出长度限制" })
  settlementLedgerId?: string;

  @IsOptional()
  @IsString({ message: "原匹配记录标识必须是文本" })
  @MaxLength(128, { message: "原匹配记录标识超出长度限制" })
  originalId?: string | null;

  @IsOptional()
  @IsString({ message: "匹配金额必须是文本" })
  @MaxLength(64, { message: "匹配金额超出长度限制" })
  amountCents?: string;

  @IsOptional()
  @IsString({ message: "发生日期必须是文本" })
  @MaxLength(64, { message: "发生日期超出长度限制" })
  occurredAt?: string;

  @IsOptional()
  @IsString({ message: "匹配说明必须是文本" })
  @MaxLength(1000, { message: "匹配说明超出长度限制" })
  reason?: string;
}

export class AbandonReceiptMatchDto {
  @IsOptional()
  @IsString({ message: "放弃原因必须是文本" })
  @MaxLength(500, { message: "放弃原因不能超过 500 字" })
  reason?: string;
}
