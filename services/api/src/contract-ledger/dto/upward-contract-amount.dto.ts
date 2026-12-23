import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import type { PrepareUpwardAmount } from "../upward-contract-amount.service";

export class PrepareUpwardAmountDto implements PrepareUpwardAmount {
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId!: string;

  @IsString({ message: "上游合同标识必须是文本" })
  @MaxLength(128, { message: "上游合同标识超出长度限制" })
  contractId!: string;

  @IsOptional()
  @IsString({ message: "被替代修订标识必须是文本" })
  @MaxLength(128, { message: "被替代修订标识超出长度限制" })
  supersedesId?: string;

  @IsIn(["fixed", "uncapped"], {
    message: "合同金额性质只能为固定金额或暂不封顶"
  })
  amountNature!: "fixed" | "uncapped";

  @IsOptional()
  @IsString({ message: "修订金额必须是文本" })
  @MaxLength(64, { message: "修订金额超出长度限制" })
  amountCents?: string;

  @IsString({ message: "生效日期必须是文本" })
  @MaxLength(64, { message: "生效日期超出长度限制" })
  effectiveAt!: string;

  @IsString({ message: "修订原因必须是文本" })
  @MaxLength(1000, { message: "修订原因超出长度限制" })
  reason!: string;

  @IsString({ message: "依据文件标识必须是文本" })
  @MaxLength(128, { message: "依据文件标识超出长度限制" })
  evidenceFileId!: string;

  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword!: string;

  @IsString({ message: "幂等键必须是文本" })
  @MaxLength(128, { message: "幂等键超出长度限制" })
  idempotencyKey!: string;
}

export class DecideUpwardAmountDto {
  @IsIn(["confirm", "return"], { message: "审核决定只能为确认或退回" })
  decision!: "confirm" | "return";

  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword!: string;
}

export class WithdrawUpwardAmountDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须是文本" })
  @MaxLength(500, { message: "撤回原因不能超过 500 字" })
  reason?: string;
}

export class UpdateUpwardAmountDraftDto {
  @IsOptional()
  @IsString({ message: "上游合同标识必须是文本" })
  @MaxLength(128, { message: "上游合同标识超出长度限制" })
  contractId?: string;

  @IsOptional()
  @IsString({ message: "被替代修订标识必须是文本" })
  @MaxLength(128, { message: "被替代修订标识超出长度限制" })
  supersedesId?: string | null;

  @IsOptional()
  @IsIn(["fixed", "uncapped"], {
    message: "合同金额性质只能为固定金额或暂不封顶"
  })
  amountNature?: "fixed" | "uncapped";

  @IsOptional()
  @IsString({ message: "修订金额必须是文本" })
  @MaxLength(64, { message: "修订金额超出长度限制" })
  amountCents?: string | null;

  @IsOptional()
  @IsString({ message: "生效日期必须是文本" })
  @MaxLength(64, { message: "生效日期超出长度限制" })
  effectiveAt?: string;

  @IsOptional()
  @IsString({ message: "修订原因必须是文本" })
  @MaxLength(1000, { message: "修订原因超出长度限制" })
  reason?: string;

  @IsOptional()
  @IsString({ message: "依据文件标识必须是文本" })
  @MaxLength(128, { message: "依据文件标识超出长度限制" })
  evidenceFileId?: string;
}

export class AbandonUpwardAmountDto {
  @IsOptional()
  @IsString({ message: "放弃原因必须是文本" })
  @MaxLength(500, { message: "放弃原因不能超过 500 字" })
  reason?: string;
}
