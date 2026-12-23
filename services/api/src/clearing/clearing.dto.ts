import type { ClearingCategory, ClearingEventKind } from "@jiangkong/shared-domain";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested
} from "class-validator";

export class ClearingCommandDto {
  @IsString({ message: "幂等键必须是文本" })
  @MaxLength(200, { message: "幂等键超出长度限制" })
  idempotencyKey!: string;

  @IsInt({ message: "预期版本必须是整数" })
  @Min(0, { message: "预期版本不能为负数" })
  expectedRevision!: number;

  @IsOptional()
  @IsString({ message: "委托人标识必须是文本" })
  @MaxLength(128, { message: "委托人标识超出长度限制" })
  delegatorUserId?: string;
}

export class CreateClearingCaseDto extends ClearingCommandDto {
  @IsOptional()
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string;

  @IsOptional()
  @IsString({ message: "施工企业分配标识必须是文本" })
  @MaxLength(128, { message: "施工企业分配标识超出长度限制" })
  constructionEnterpriseAssignmentId?: string;

  @IsString({ message: "清分分类必须是文本" })
  @MaxLength(64, { message: "清分分类超出长度限制" })
  category!: ClearingCategory;

  @IsOptional()
  @IsString({ message: "受控主体标识必须是文本" })
  @MaxLength(200, { message: "受控主体标识超出长度限制" })
  governedSubjectKey?: string;

  @IsOptional()
  @IsString({ message: "权威上限金额必须是文本" })
  @MaxLength(64, { message: "权威上限金额超出长度限制" })
  authoritativeGrossCapCents?: string;

  @IsOptional()
  @IsString({ message: "权威基线选择凭据必须是文本" })
  @MaxLength(256, { message: "权威基线选择凭据超出长度限制" })
  authoritySelectionRef?: string;

  @IsOptional()
  @IsString({ message: "保障专款金额必须是文本" })
  @MaxLength(64, { message: "保障专款金额超出长度限制" })
  guaranteeTrancheAmountCents?: string;
}

export class CreateClearingEventDto extends ClearingCommandDto {
  @IsString({ message: "清分事件类型必须是文本" })
  @MaxLength(64, { message: "清分事件类型超出长度限制" })
  kind!: ClearingEventKind;

  @IsOptional()
  @IsString({ message: "清分金额必须是文本" })
  @MaxLength(64, { message: "清分金额超出长度限制" })
  amountCents?: string;

  @IsOptional()
  @IsIn(["A", "B"], { message: "清分证据等级只能为 A 或 B" })
  evidenceLevel?: "A" | "B";

  @IsOptional()
  @IsString({ message: "应付款凭据标识必须是文本" })
  @MaxLength(200, { message: "应付款凭据标识超出长度限制" })
  payableRef?: string;

  @IsOptional()
  @IsObject({ message: "事件载荷必须是对象" })
  payload?: Record<string, unknown>;

  @IsOptional()
  @IsObject({ message: "核对意图必须是对象" })
  reconciliationIntent?: Record<string, unknown>;

  @IsOptional()
  @IsString({ message: "业务说明必须是文本" })
  @MaxLength(1000, { message: "业务说明长度超出限制" })
  businessReason?: string;

  @IsOptional()
  @IsString({ message: "证据凭据必须是文本" })
  @MaxLength(500, { message: "证据凭据超出长度限制" })
  evidenceRef?: string;
}

export class SubmitClearingEventDto extends ClearingCommandDto {
  @IsOptional()
  @IsString({ message: "事件版本标识必须是文本" })
  @MaxLength(128, { message: "事件版本标识超出长度限制" })
  eventVersionId?: string;

  @IsOptional()
  @IsString({ message: "预期摘要指纹必须是文本" })
  @MaxLength(128, { message: "预期摘要指纹超出长度限制" })
  expectedFingerprint?: string;
}

export class AttestClearingEventDto extends ClearingCommandDto {
  @IsOptional()
  @IsString({ message: "事件版本标识必须是文本" })
  @MaxLength(128, { message: "事件版本标识超出长度限制" })
  eventVersionId?: string;

  @IsOptional()
  @IsString({ message: "预期摘要指纹必须是文本" })
  @MaxLength(128, { message: "预期摘要指纹超出长度限制" })
  expectedFingerprint?: string;
}

export class ClearingAllocationDto {
  @IsOptional()
  @IsString({ message: "来源事件版本标识必须是文本" })
  @MaxLength(128, { message: "来源事件版本标识超出长度限制" })
  sourceEventVersionId?: string;

  @IsOptional()
  @IsString({ message: "来源选择凭据必须是文本" })
  @MaxLength(256, { message: "来源选择凭据超出长度限制" })
  sourceSelectionRef?: string;

  @IsIn(["authority_cap", "withheld", "final_confirmed", "supplemental"], {
    message: "清分分摊来源类型不正确"
  })
  sourceKind!: "authority_cap" | "withheld" | "final_confirmed" | "supplemental";

  @IsString({ message: "分摊金额必须是文本" })
  @MaxLength(64, { message: "分摊金额超出长度限制" })
  amountCents!: string;
}

export class ConfirmClearingEventDto extends ClearingCommandDto {
  @IsOptional()
  @IsArray({ message: "清分分摊明细必须是数组" })
  @ArrayMaxSize(200, { message: "清分分摊明细不能超过二百条" })
  @ValidateNested({ each: true })
  @Type(() => ClearingAllocationDto)
  allocations?: ClearingAllocationDto[];

  @IsOptional()
  @IsString({ message: "配对扣留金额必须是文本" })
  @MaxLength(64, { message: "配对扣留金额超出长度限制" })
  pairedWithheldAmountCents?: string;

  @IsOptional()
  @IsString({ message: "事件版本标识必须是文本" })
  @MaxLength(128, { message: "事件版本标识超出长度限制" })
  eventVersionId?: string;

  @IsOptional()
  @IsString({ message: "预期摘要指纹必须是文本" })
  @MaxLength(128, { message: "预期摘要指纹超出长度限制" })
  expectedFingerprint?: string;

  @IsOptional()
  @IsInt({ message: "预期事项版本必须是整数" })
  @Min(0, { message: "预期事项版本不能为负数" })
  expectedCaseRevision?: number;

  @IsOptional()
  @IsBoolean({ message: "确认标志必须是布尔值" })
  confirmed?: boolean;

  @IsOptional()
  @IsString({ message: "确认证明标识必须是文本" })
  @MaxLength(128, { message: "确认证明标识超出长度限制" })
  attestationId?: string;
}

export class ReturnClearingEventDto extends ClearingCommandDto {
  @IsString({ message: "退回原因必须是文本" })
  @MaxLength(1000, { message: "退回原因超出长度限制" })
  reason!: string;
}

export class ReopenClearingEventDto extends ClearingCommandDto {
  @IsString({ message: "重开原因必须是文本" })
  @MaxLength(1000, { message: "重开原因超出长度限制" })
  reason!: string;
}

export class DeleteClearingEventDraftDto {
  @IsInt({ message: "草稿版本必须是整数" })
  @Min(1, { message: "草稿版本必须是正整数" })
  expectedRevision!: number;
}

export class WithdrawClearingEventDto {
  @IsOptional()
  @IsString({ message: "幂等键必须是文本" })
  @MaxLength(200, { message: "幂等键超出长度限制" })
  idempotencyKey?: string;

  @IsOptional()
  @IsInt({ message: "预期版本必须是整数" })
  @Min(0, { message: "预期版本不能为负数" })
  expectedRevision?: number;

  @IsOptional()
  @IsString({ message: "委托人标识必须是文本" })
  @MaxLength(128, { message: "委托人标识超出长度限制" })
  delegatorUserId?: string;

  @IsOptional()
  @IsString({ message: "撤回原因必须是文本" })
  @MaxLength(500, { message: "撤回原因不能超过 500 字" })
  reason?: string;
}
