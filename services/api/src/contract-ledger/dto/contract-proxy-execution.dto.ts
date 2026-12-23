import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested
} from "class-validator";
import type { PrepareProxyExecution } from "../contract-proxy-execution.service";

export class ProxyExecutionAllocationDto {
  @IsString({ message: "分摊来源引用必须是文本" })
  @MaxLength(200, { message: "分摊来源引用超出长度限制" })
  sourceRef!: string;

  @IsString({ message: "分摊金额必须是文本" })
  @MaxLength(64, { message: "分摊金额超出长度限制" })
  amountCents!: string;
}

export class PrepareProxyExecutionDto implements PrepareProxyExecution {
  @IsOptional()
  @IsString({ message: "收款银行流水标识必须是文本" })
  @MaxLength(128, { message: "收款银行流水标识超出长度限制" })
  receivingBankObservationId?: string;

  @IsOptional()
  @IsString({ message: "银行流水标识必须是文本" })
  @MaxLength(128, { message: "银行流水标识超出长度限制" })
  bankObservationId?: string;

  @IsOptional()
  @IsArray({ message: "分摊明细必须是数组" })
  @ArrayMaxSize(200, { message: "分摊明细不能超过二百条" })
  @ValidateNested({ each: true })
  @Type(() => ProxyExecutionAllocationDto)
  allocations?: ProxyExecutionAllocationDto[];

  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId!: string;

  @IsString({ message: "来源文书引用必须是文本" })
  @MaxLength(200, { message: "来源文书引用超出长度限制" })
  sourceRef!: string;

  @IsIn(["payment", "refund", "repayment"], {
    message: "代付执行分录类型只能为付款、退款或还款"
  })
  entryKind!: "payment" | "refund" | "repayment";

  @IsOptional()
  @IsString({ message: "原执行记录标识必须是文本" })
  @MaxLength(128, { message: "原执行记录标识超出长度限制" })
  originalId?: string;

  @IsString({ message: "执行金额必须是文本" })
  @MaxLength(64, { message: "执行金额超出长度限制" })
  amountCents!: string;

  @IsString({ message: "发生日期必须是文本" })
  @MaxLength(64, { message: "发生日期超出长度限制" })
  occurredAt!: string;

  @IsString({ message: "实际付款方标识必须是文本" })
  @MaxLength(200, { message: "实际付款方标识超出长度限制" })
  actualPayerKey!: string;

  @IsString({ message: "银行流水参考号必须是文本" })
  @MaxLength(200, { message: "银行流水参考号超出长度限制" })
  bankReference!: string;

  @IsString({ message: "依据文件标识必须是文本" })
  @MaxLength(128, { message: "依据文件标识超出长度限制" })
  evidenceFileId!: string;

  @IsString({ message: "代付说明必须是文本" })
  @MaxLength(1000, { message: "代付说明超出长度限制" })
  reason!: string;

  @IsOptional()
  @IsString({ message: "关联请款单标识必须是文本" })
  @MaxLength(128, { message: "关联请款单标识超出长度限制" })
  paymentRequestId?: string;

  @IsString({ message: "幂等键必须是文本" })
  @MaxLength(128, { message: "幂等键超出长度限制" })
  idempotencyKey!: string;

  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword!: string;
}

export class DecideProxyExecutionDto {
  @IsIn(["confirm", "return"], { message: "审核决定只能为确认或退回" })
  decision!: "confirm" | "return";

  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword!: string;
}

export class WithdrawProxyExecutionDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须是文本" })
  @MaxLength(500, { message: "撤回原因不能超过 500 字" })
  reason?: string;
}

export class UpdateProxyExecutionDraftDto {
  @IsOptional()
  @IsString({ message: "收款银行流水标识必须是文本" })
  @MaxLength(128, { message: "收款银行流水标识超出长度限制" })
  receivingBankObservationId?: string | null;

  @IsOptional()
  @IsString({ message: "银行流水标识必须是文本" })
  @MaxLength(128, { message: "银行流水标识超出长度限制" })
  bankObservationId?: string | null;

  @IsOptional()
  @IsArray({ message: "分摊明细必须是数组" })
  @ArrayMaxSize(200, { message: "分摊明细不能超过二百条" })
  @ValidateNested({ each: true })
  @Type(() => ProxyExecutionAllocationDto)
  allocations?: ProxyExecutionAllocationDto[];

  @IsOptional()
  @IsString({ message: "来源文书引用必须是文本" })
  @MaxLength(200, { message: "来源文书引用超出长度限制" })
  sourceRef?: string;

  @IsOptional()
  @IsIn(["payment", "refund", "repayment"], {
    message: "代付执行分录类型只能为付款、退款或还款"
  })
  entryKind?: "payment" | "refund" | "repayment";

  @IsOptional()
  @IsString({ message: "原执行记录标识必须是文本" })
  @MaxLength(128, { message: "原执行记录标识超出长度限制" })
  originalId?: string | null;

  @IsOptional()
  @IsString({ message: "执行金额必须是文本" })
  @MaxLength(64, { message: "执行金额超出长度限制" })
  amountCents?: string;

  @IsOptional()
  @IsString({ message: "发生日期必须是文本" })
  @MaxLength(64, { message: "发生日期超出长度限制" })
  occurredAt?: string;

  @IsOptional()
  @IsString({ message: "实际付款方标识必须是文本" })
  @MaxLength(200, { message: "实际付款方标识超出长度限制" })
  actualPayerKey?: string;

  @IsOptional()
  @IsString({ message: "银行流水参考号必须是文本" })
  @MaxLength(200, { message: "银行流水参考号超出长度限制" })
  bankReference?: string;

  @IsOptional()
  @IsString({ message: "依据文件标识必须是文本" })
  @MaxLength(128, { message: "依据文件标识超出长度限制" })
  evidenceFileId?: string;

  @IsOptional()
  @IsString({ message: "代付说明必须是文本" })
  @MaxLength(1000, { message: "代付说明超出长度限制" })
  reason?: string;

  @IsOptional()
  @IsString({ message: "关联请款单标识必须是文本" })
  @MaxLength(128, { message: "关联请款单标识超出长度限制" })
  paymentRequestId?: string | null;
}

export class AbandonProxyExecutionDto {
  @IsOptional()
  @IsString({ message: "放弃原因必须是文本" })
  @MaxLength(500, { message: "放弃原因不能超过 500 字" })
  reason?: string;
}
