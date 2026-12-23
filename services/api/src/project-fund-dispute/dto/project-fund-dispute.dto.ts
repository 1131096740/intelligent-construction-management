import type {
  ProjectFundDisputeEntryKind,
  ProjectFundDisputeFundHolderKind,
  ProjectFundDisputeKind,
  ProjectFundDisputeTransitionAction
} from "@jiangkong/shared-domain";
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
import type { ProjectFundDisputeDraftCommand } from "../project-fund-dispute.domain";
import type { ProjectFundDisputeTransitionCommand } from "../project-fund-dispute.service";

export class ProjectFundDisputeReplacementImpactDto {
  @IsString({ message: "替代经营影响分录标识必须是文本" })
  @MaxLength(128, { message: "替代经营影响分录标识超出长度限制" })
  operatingImpactEntryId!: string;

  @IsString({ message: "替代金额必须是文本" })
  @MaxLength(64, { message: "替代金额超出长度限制" })
  amountCents!: string;
}

export class ProjectFundDisputeDraftDto implements ProjectFundDisputeDraftCommand {
  @IsOptional()
  @IsString({ message: "争议资金标识必须是文本" })
  @MaxLength(128, { message: "争议资金标识超出长度限制" })
  disputeId?: string;

  @IsOptional()
  @IsString({ message: "分录标识必须是文本" })
  @MaxLength(128, { message: "分录标识超出长度限制" })
  entryId?: string;

  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId!: string;

  @IsString({ message: "业务编号必须是文本" })
  @MaxLength(128, { message: "业务编号超出长度限制" })
  businessCode!: string;

  @IsOptional()
  @IsString({ message: "挂靠分配标识必须是文本" })
  @MaxLength(128, { message: "挂靠分配标识超出长度限制" })
  affiliateAssignmentId?: string;

  @IsString({ message: "资金持有人类型必须是文本" })
  @MaxLength(64, { message: "资金持有人类型超出长度限制" })
  fundHolderKind!: ProjectFundDisputeFundHolderKind;

  @IsString({ message: "资金持有人标识必须是文本" })
  @MaxLength(128, { message: "资金持有人标识超出长度限制" })
  fundHolderId!: string;

  @IsString({ message: "争议分类必须是文本" })
  @MaxLength(64, { message: "争议分类超出长度限制" })
  disputeKind!: ProjectFundDisputeKind;

  @IsString({ message: "相对方类型必须是文本" })
  @MaxLength(64, { message: "相对方类型超出长度限制" })
  counterpartyKind!: string;

  @IsString({ message: "相对方标识必须是文本" })
  @MaxLength(128, { message: "相对方标识超出长度限制" })
  counterpartyId!: string;

  @IsString({ message: "相对方名称快照必须是文本" })
  @MaxLength(300, { message: "相对方名称快照超出长度限制" })
  counterpartyNameSnapshot!: string;

  @IsString({ message: "关联合同或文书编号必须是文本" })
  @MaxLength(200, { message: "关联合同或文书编号超出长度限制" })
  referenceCode!: string;

  @IsString({ message: "依据类型必须是文本" })
  @MaxLength(64, { message: "依据类型超出长度限制" })
  basisKind!: string;

  @IsString({ message: "依据标识或摘要哈希必须是文本" })
  @MaxLength(256, { message: "依据标识或摘要哈希超出长度限制" })
  basisBusinessIdOrEvidenceSha256!: string;

  @IsString({ message: "分录类型必须是文本" })
  @MaxLength(64, { message: "分录类型超出长度限制" })
  entryKind!: ProjectFundDisputeEntryKind;

  @IsOptional()
  @IsString({ message: "调整原分录标识必须是文本" })
  @MaxLength(128, { message: "调整原分录标识超出长度限制" })
  adjustsEntryId?: string;

  @IsString({ message: "争议金额必须是文本" })
  @MaxLength(64, { message: "争议金额超出长度限制" })
  amountCents!: string;

  @IsString({ message: "发生日期必须是文本" })
  @MaxLength(64, { message: "发生日期超出长度限制" })
  occurredAt!: string;

  @IsOptional()
  @IsIn(["A", "B", "C"], { message: "证据等级只能为 A、B 或 C" })
  evidenceLevel?: "A" | "B" | "C";

  @IsString({ message: "依据文件标识必须是文本" })
  @MaxLength(128, { message: "依据文件标识超出长度限制" })
  evidenceFileId!: string;

  @IsString({ message: "依据文件摘要必须是文本" })
  @MaxLength(128, { message: "依据文件摘要超出长度限制" })
  evidenceSha256!: string;

  @IsString({ message: "争议摘要必须是文本" })
  @MaxLength(1000, { message: "争议摘要超出长度限制" })
  disputeSummary!: string;

  @IsOptional()
  @IsString({ message: "处置依据说明必须是文本" })
  @MaxLength(1000, { message: "处置依据说明超出长度限制" })
  resolutionBasisSummary?: string;

  @IsOptional()
  @IsArray({ message: "替代影响列表必须是数组" })
  @ArrayMaxSize(200, { message: "替代影响列表最多二百条" })
  @ValidateNested({ each: true })
  @Type(() => ProjectFundDisputeReplacementImpactDto)
  replacementImpacts?: ProjectFundDisputeReplacementImpactDto[];

  @IsString({ message: "幂等键必须是文本" })
  @MaxLength(128, { message: "幂等键超出长度限制" })
  idempotencyKey!: string;

  @IsOptional()
  @IsInt({ message: "预期版本必须是整数" })
  @Min(1, { message: "预期版本必须是正整数" })
  expectedRevision?: number;
}

export class ProjectFundDisputeTransitionDto
  implements Omit<ProjectFundDisputeTransitionCommand, "entryId">
{
  @IsString({ message: "流转动作必须是文本" })
  @MaxLength(64, { message: "流转动作超出长度限制" })
  action!: ProjectFundDisputeTransitionAction;

  @IsInt({ message: "预期版本必须是整数" })
  @Min(1, { message: "预期版本必须是正整数" })
  expectedRevision!: number;

  @IsString({ message: "预期摘要指纹必须是文本" })
  @MaxLength(128, { message: "预期摘要指纹超出长度限制" })
  expectedFingerprint!: string;

  @IsString({ message: "幂等键必须是文本" })
  @MaxLength(128, { message: "幂等键超出长度限制" })
  idempotencyKey!: string;

  @IsOptional()
  @IsString({ message: "处理原因必须是文本" })
  @MaxLength(1000, { message: "处理原因超出长度限制" })
  reason?: string;
}

export class DeleteProjectFundDisputeDraftDto {
  @IsInt({ message: "草稿版本必须是整数" })
  @Min(1, { message: "草稿版本必须是正整数" })
  expectedRevision!: number;
}

export class ProjectFundDisputeWithdrawDto {
  @IsOptional()
  @IsInt({ message: "预期版本必须是整数" })
  @Min(1, { message: "预期版本必须是正整数" })
  expectedRevision?: number;

  @IsOptional()
  @IsString({ message: "预期摘要指纹必须是文本" })
  @MaxLength(128, { message: "预期摘要指纹超出长度限制" })
  expectedFingerprint?: string;

  @IsOptional()
  @IsString({ message: "幂等键必须是文本" })
  @MaxLength(128, { message: "幂等键超出长度限制" })
  idempotencyKey?: string;

  @IsOptional()
  @IsString({ message: "撤回原因必须是文本" })
  @MaxLength(1000, { message: "撤回原因超出长度限制" })
  reason?: string;
}

export class ProjectFundDisputeAbandonDto {
  @IsOptional()
  @IsInt({ message: "预期版本必须是整数" })
  @Min(1, { message: "预期版本必须是正整数" })
  expectedRevision?: number;

  @IsOptional()
  @IsString({ message: "预期摘要指纹必须是文本" })
  @MaxLength(128, { message: "预期摘要指纹超出长度限制" })
  expectedFingerprint?: string;

  @IsOptional()
  @IsString({ message: "幂等键必须是文本" })
  @MaxLength(128, { message: "幂等键超出长度限制" })
  idempotencyKey?: string;

  @IsOptional()
  @IsString({ message: "放弃原因必须是文本" })
  @MaxLength(1000, { message: "放弃原因超出长度限制" })
  reason?: string;
}
