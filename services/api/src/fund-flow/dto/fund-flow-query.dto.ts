import { IsOptional, IsString, MaxLength } from "class-validator";
import { IsStringOrNumber } from "../../validation/dto-input-helpers";

export class FundFlowQueryDto {
  @IsOptional()
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string;

  @IsOptional()
  @IsString({ message: "参与公司标识必须是文本" })
  @MaxLength(128, { message: "参与公司标识超出长度限制" })
  companyEntityId?: string;

  @IsOptional()
  @IsString({ message: "开始日期必须是文本" })
  @MaxLength(64, { message: "开始日期超出长度限制" })
  dateFrom?: string;

  @IsOptional()
  @IsString({ message: "结束日期必须是文本" })
  @MaxLength(64, { message: "结束日期超出长度限制" })
  dateTo?: string;

  @IsOptional()
  @IsString({ message: "资金流水类型必须是文本" })
  @MaxLength(64, { message: "资金流水类型超出长度限制" })
  type?: string;

  @IsOptional()
  @IsString({ message: "关键词必须是文本" })
  @MaxLength(120, { message: "关键词超出长度限制" })
  keyword?: string;

  @IsOptional()
  @IsString({ message: "排序参数必须是文本" })
  @MaxLength(32, { message: "排序参数超出长度限制" })
  sort?: string;

  @IsOptional()
  @IsStringOrNumber({ message: "页码格式不正确" })
  page?: string | number;

  @IsOptional()
  @IsStringOrNumber({ message: "每页条数格式不正确" })
  pageSize?: string | number;
}
