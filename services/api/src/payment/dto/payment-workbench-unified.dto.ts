import { IsIn, IsOptional, IsString, MaxLength, ValidateIf } from "class-validator";
import {
  PAYMENT_WORKBENCH_BUCKETS,
  PAYMENT_WORKBENCH_RELATIONSHIPS,
  PAYMENT_WORKBENCH_STAGE_FILTERS,
  type PaymentWorkbenchBucket,
  type PaymentWorkbenchRelationship,
  type PaymentWorkbenchStageFilter
} from "@jiangkong/shared-domain";
import { IsStringOrNumber, IsStringOrStringArray } from "../../validation/dto-input-helpers";

export class PaymentWorkbenchUnifiedQueryDto {
  @ValidateIf((_o, value) => value !== undefined && value !== null && value !== "")
  @IsIn(PAYMENT_WORKBENCH_BUCKETS, { message: "付款工作台视图参数不正确" })
  view?: PaymentWorkbenchBucket;

  @ValidateIf((_o, value) => value !== undefined && value !== null && value !== "")
  @IsIn(PAYMENT_WORKBENCH_RELATIONSHIPS, { message: "合同分类筛选参数不正确" })
  relationship?: PaymentWorkbenchRelationship;

  @ValidateIf((_o, value) => value !== undefined && value !== null && value !== "")
  @IsIn(PAYMENT_WORKBENCH_STAGE_FILTERS, { message: "办理阶段筛选参数不正确" })
  stage?: PaymentWorkbenchStageFilter;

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

export class PaymentWorkbenchUnifiedExportQueryDto extends PaymentWorkbenchUnifiedQueryDto {
  @IsOptional()
  @IsStringOrStringArray(200, 128, { message: "导出列参数格式不正确" })
  columns?: string | string[];
}

export class PaymentLedgerCrossCountsQueryDto {
  @IsOptional()
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string;
}
