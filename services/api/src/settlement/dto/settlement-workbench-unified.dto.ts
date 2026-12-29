import { IsIn, IsOptional, IsString, MaxLength, ValidateIf } from "class-validator";
import {
  SETTLEMENT_WORKBENCH_BUCKETS,
  SETTLEMENT_WORKBENCH_DIRECTIONS,
  SETTLEMENT_WORKBENCH_STAGE_FILTERS,
  type ContractRelationship,
  type SettlementWorkbenchBucket,
  type SettlementWorkbenchDirectionFilter,
  type SettlementWorkbenchStageFilter
} from "@jiangkong/shared-domain";
import { IsStringOrNumber, IsStringOrStringArray } from "../../validation/dto-input-helpers";

const SETTLEMENT_WORKBENCH_RELATIONSHIPS = [
  "inside",
  "outside",
  "upward",
  "owner",
  "unclassified"
] as const;

export class SettlementWorkbenchUnifiedQueryDto {
  @ValidateIf((_o, value) => value !== undefined && value !== null && value !== "")
  @IsIn(SETTLEMENT_WORKBENCH_BUCKETS, { message: "结算工作台视图参数不正确" })
  view?: SettlementWorkbenchBucket;

  @ValidateIf((_o, value) => value !== undefined && value !== null && value !== "")
  @IsIn(SETTLEMENT_WORKBENCH_RELATIONSHIPS, { message: "合同分类筛选参数不正确" })
  relationship?: ContractRelationship;

  @ValidateIf((_o, value) => value !== undefined && value !== null && value !== "")
  @IsIn(SETTLEMENT_WORKBENCH_STAGE_FILTERS, { message: "办理阶段筛选参数不正确" })
  stage?: SettlementWorkbenchStageFilter;

  @ValidateIf((_o, value) => value !== undefined && value !== null && value !== "")
  @IsIn(SETTLEMENT_WORKBENCH_DIRECTIONS, { message: "结算方向筛选参数不正确" })
  direction?: SettlementWorkbenchDirectionFilter;

  @IsOptional()
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string;

  @IsOptional()
  @IsString({ message: "关键词必须是文本" })
  @MaxLength(200, { message: "关键词最多两百字" })
  keyword?: string;

  @IsOptional()
  @IsString({ message: "开始日期格式不正确" })
  @MaxLength(32, { message: "开始日期格式不正确" })
  dateFrom?: string;

  @IsOptional()
  @IsString({ message: "结束日期格式不正确" })
  @MaxLength(32, { message: "结束日期格式不正确" })
  dateTo?: string;

  @IsOptional()
  @IsString({ message: "排序条件必须是文本" })
  @MaxLength(64, { message: "排序条件超出长度限制" })
  sort?: string;

  @IsOptional()
  @IsStringOrNumber({ message: "页码格式不正确" })
  page?: string | number;

  @IsOptional()
  @IsStringOrNumber({ message: "每页条数格式不正确" })
  pageSize?: string | number;
}

export class SettlementWorkbenchUnifiedExportQueryDto extends SettlementWorkbenchUnifiedQueryDto {
  @IsOptional()
  @IsStringOrStringArray(200, 128, { message: "导出列参数格式不正确" })
  columns?: string | string[];
}

export class SettlementLedgerCrossCountsQueryDto {
  @IsOptional()
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string;
}
