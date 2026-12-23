import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested
} from "class-validator";
import type { PrepareEconomicReview } from "../contract-economic-review.service";

export class EconomicReviewCoverageLineDto {
  @IsString({ message: "履约覆盖分项名称必须是文本" })
  @MaxLength(200, { message: "履约覆盖分项名称超出长度限制" })
  scope!: string;

  @IsOptional()
  @IsInt({ message: "数值协议版本必须是整数" })
  numericProtocolVersion?: number;

  @IsOptional()
  @IsString({ message: "左方覆盖金额(分)必须是文本" })
  @MaxLength(64, { message: "左方覆盖金额超出长度限制" })
  leftAmountCents?: string | null;

  @IsOptional()
  @IsString({ message: "右方覆盖金额(分)必须是文本" })
  @MaxLength(64, { message: "右方覆盖金额超出长度限制" })
  rightAmountCents?: string | null;

  @IsOptional()
  @IsString({ message: "左方覆盖金额(元)必须是文本" })
  @MaxLength(64, { message: "左方覆盖金额超出长度限制" })
  leftAmountYuan?: string;

  @IsOptional()
  @IsString({ message: "右方覆盖金额(元)必须是文本" })
  @MaxLength(64, { message: "右方覆盖金额超出长度限制" })
  rightAmountYuan?: string;

  @IsIn(["left", "right"], { message: "覆盖归属方只能为 left 或 right" })
  owner!: "left" | "right";
}

export class ExpectedDirectSourcePinDto {
  @IsString({ message: "直签来源文书引用必须是文本" })
  @MaxLength(200, { message: "直签来源文书引用超出长度限制" })
  sourceRef!: string;

  @IsString({ message: "合同版本标识必须是文本" })
  @MaxLength(128, { message: "合同版本标识超出长度限制" })
  contractVersionId!: string;

  @IsInt({ message: "直签来源版本号必须是整数" })
  @Min(1, { message: "直签来源版本号必须是正整数" })
  sourceRevision!: number;

  @IsString({ message: "直签来源校验摘要必须是文本" })
  @MaxLength(128, { message: "直签来源校验摘要超出长度限制" })
  inputSha256!: string;
}

export class PrepareEconomicReviewDto implements PrepareEconomicReview {
  @IsOptional()
  @IsString({ message: "目标生效文书引用必须是文本" })
  @MaxLength(200, { message: "目标生效文书引用超出长度限制" })
  targetSourceRef?: string;

  @IsOptional()
  @IsString({ message: "被替代复核标识必须是文本" })
  @MaxLength(128, { message: "被替代复核标识超出长度限制" })
  supersedesReviewId?: string;

  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId!: string;

  @IsString({ message: "左侧文书引用必须是文本" })
  @MaxLength(200, { message: "左侧文书引用超出长度限制" })
  leftSourceRef!: string;

  @IsString({ message: "右侧文书引用必须是文本" })
  @MaxLength(200, { message: "右侧文书引用超出长度限制" })
  rightSourceRef!: string;

  @IsString({ message: "履约覆盖关系必须是文本" })
  @MaxLength(64, { message: "履约覆盖关系超出长度限制" })
  relation!: string;

  @IsArray({ message: "履约覆盖明细必须是数组" })
  @ArrayMaxSize(200, { message: "履约覆盖明细不能超过二百条" })
  @ValidateNested({ each: true })
  @Type(() => EconomicReviewCoverageLineDto)
  coverage!: EconomicReviewCoverageLineDto[];

  @IsString({ message: "复核说明必须是文本" })
  @MaxLength(1000, { message: "复核说明超出长度限制" })
  reason!: string;

  @IsString({ message: "幂等键必须是文本" })
  @MaxLength(128, { message: "幂等键超出长度限制" })
  idempotencyKey!: string;

  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword!: string;

  @IsOptional()
  @IsArray({ message: "直签核对基线列表必须是数组" })
  @ArrayMaxSize(10, { message: "直签核对基线列表超出限制" })
  @ValidateNested({ each: true })
  @Type(() => ExpectedDirectSourcePinDto)
  expectedDirectSources?: ExpectedDirectSourcePinDto[];
}

export class EconomicSettlementAllocationDto {
  @IsString({ message: "结算分项标识必须是文本" })
  @MaxLength(200, { message: "结算分项标识超出长度限制" })
  scopeKey!: string;

  @IsOptional()
  @IsInt({ message: "数值协议版本必须是整数" })
  numericProtocolVersion?: number;

  @IsOptional()
  @IsString({ message: "分项金额(分)必须是文本" })
  @MaxLength(64, { message: "分项金额超出长度限制" })
  amountCents?: string | null;

  @IsOptional()
  @IsString({ message: "分项金额(元)必须是文本" })
  @MaxLength(64, { message: "分项金额超出长度限制" })
  amountYuan?: string;
}

export class PrepareEconomicSettlementDto {
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId!: string;

  @IsString({ message: "结算来源引用必须是文本" })
  @MaxLength(200, { message: "结算来源引用超出长度限制" })
  sourceRef!: string;

  @IsArray({ message: "结算分项分配明细必须是数组" })
  @ArrayMaxSize(200, { message: "结算分项分配明细不能超过二百条" })
  @ValidateNested({ each: true })
  @Type(() => EconomicSettlementAllocationDto)
  allocations!: EconomicSettlementAllocationDto[];

  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword!: string;
}

export class DecideEconomicReviewDto {
  @IsInt({ message: "复核版本必须是整数" })
  @Min(1, { message: "复核版本必须是正整数" })
  revision!: number;

  @IsIn(["confirm", "return"], { message: "复核决定只能为确认或退回" })
  decision!: "confirm" | "return";

  @IsOptional()
  @IsString({ message: "退回或确认说明必须是文本" })
  @MaxLength(1000, { message: "说明长度超出限制" })
  reason?: string;

  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword!: string;
}

export class WithdrawEconomicReviewDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须是文本" })
  @MaxLength(500, { message: "撤回原因不能超过 500 字" })
  reason?: string;
}

export class UpdateEconomicReviewDraftDto {
  @IsOptional()
  @IsString({ message: "目标生效文书引用必须是文本" })
  @MaxLength(200, { message: "目标生效文书引用超出长度限制" })
  targetSourceRef?: string | null;

  @IsOptional()
  @IsString({ message: "被替代复核标识必须是文本" })
  @MaxLength(128, { message: "被替代复核标识超出长度限制" })
  supersedesReviewId?: string | null;

  @IsOptional()
  @IsString({ message: "左侧文书引用必须是文本" })
  @MaxLength(200, { message: "左侧文书引用超出长度限制" })
  leftSourceRef?: string;

  @IsOptional()
  @IsString({ message: "右侧文书引用必须是文本" })
  @MaxLength(200, { message: "右侧文书引用超出长度限制" })
  rightSourceRef?: string;

  @IsOptional()
  @IsString({ message: "履约覆盖关系必须是文本" })
  @MaxLength(64, { message: "履约覆盖关系超出长度限制" })
  relation?: string;

  @IsOptional()
  @IsArray({ message: "履约覆盖明细必须是数组" })
  @ArrayMaxSize(200, { message: "履约覆盖明细不能超过二百条" })
  @ValidateNested({ each: true })
  @Type(() => EconomicReviewCoverageLineDto)
  coverage?: EconomicReviewCoverageLineDto[];

  @IsOptional()
  @IsString({ message: "复核说明必须是文本" })
  @MaxLength(1000, { message: "复核说明超出长度限制" })
  reason?: string;

  @IsOptional()
  @IsArray({ message: "直签核对基线列表必须是数组" })
  @ArrayMaxSize(10, { message: "直签核对基线列表超出限制" })
  @ValidateNested({ each: true })
  @Type(() => ExpectedDirectSourcePinDto)
  expectedDirectSources?: ExpectedDirectSourcePinDto[];
}

export class AbandonEconomicReviewDto {
  @IsOptional()
  @IsString({ message: "放弃原因必须是文本" })
  @MaxLength(500, { message: "放弃原因不能超过 500 字" })
  reason?: string;
}
