import { IsOptional, IsString, MaxLength } from "class-validator";
import {
  IsStringOrNumber,
  IsStringOrStringArray
} from "../../validation/dto-input-helpers";

/**
 * 通用业务台账导出查询参数。
 * HTTP Query 入参默认保持文本/文本数组形态，避免启用隐式类型转换。
 */
export class LedgerExportQueryDto {
  @IsOptional()
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string;

  @IsOptional()
  @IsString({ message: "开始日期必须是文本" })
  @MaxLength(64, { message: "开始日期超出长度限制" })
  dateFrom?: string;

  @IsOptional()
  @IsString({ message: "结束日期必须是文本" })
  @MaxLength(64, { message: "结束日期超出长度限制" })
  dateTo?: string;

  @IsOptional()
  @IsString({ message: "状态筛选必须是文本" })
  @MaxLength(128, { message: "状态筛选超出长度限制" })
  status?: string;

  @IsOptional()
  @IsString({ message: "关键词必须是文本" })
  @MaxLength(200, { message: "关键词最多二百字" })
  keyword?: string;

  @IsOptional()
  @IsString({ message: "排序条件必须是文本" })
  @MaxLength(128, { message: "排序条件超出长度限制" })
  sort?: string;

  @IsOptional()
  @IsStringOrStringArray(200, 128, { message: "导出列参数格式不正确" })
  columns?: string | string[];
}

export class PagedLedgerQueryDto extends LedgerExportQueryDto {
  @IsOptional()
  @IsStringOrNumber({ message: "页码格式不正确" })
  page?: string | number;

  @IsOptional()
  @IsStringOrNumber({ message: "每页条数格式不正确" })
  pageSize?: string | number;
}

export class ContractLifecycleLedgerQueryDto extends PagedLedgerQueryDto {
  @IsOptional()
  @IsString({ message: "台账视图参数必须是文本" })
  @MaxLength(64, { message: "台账视图参数超出长度限制" })
  view?: string;

  @IsOptional()
  @IsString({ message: "台账范围参数必须是文本" })
  @MaxLength(64, { message: "台账范围参数超出长度限制" })
  scope?: string;
}

export class ContractLedgerExportQueryDto extends LedgerExportQueryDto {
  @IsOptional()
  @IsString({ message: "台账视图参数必须是文本" })
  @MaxLength(64, { message: "台账视图参数超出长度限制" })
  view?: string;

  @IsOptional()
  @IsString({ message: "台账范围参数必须是文本" })
  @MaxLength(64, { message: "台账范围参数超出长度限制" })
  scope?: string;

  @IsOptional()
  @IsStringOrNumber({ message: "页码格式不正确" })
  page?: string | number;

  @IsOptional()
  @IsStringOrNumber({ message: "每页条数格式不正确" })
  pageSize?: string | number;
}

export class SignedSettlementLedgerQueryDto extends PagedLedgerQueryDto {}

export class SignedSettlementExportQueryDto extends LedgerExportQueryDto {
  @IsOptional()
  @IsStringOrNumber({ message: "页码格式不正确" })
  page?: string | number;

  @IsOptional()
  @IsStringOrNumber({ message: "每页条数格式不正确" })
  pageSize?: string | number;
}

export class PaymentListQueryDto extends PagedLedgerQueryDto {
  @IsOptional()
  @IsString({ message: "付款台账视图参数必须是文本" })
  @MaxLength(64, { message: "付款台账视图参数超出长度限制" })
  view?: string;

  @IsOptional()
  @IsStringOrNumber({ message: "返回条数格式不正确" })
  limit?: string | number;
}

export class PaymentLedgerExportQueryDto extends LedgerExportQueryDto {
  @IsOptional()
  @IsString({ message: "付款台账视图参数必须是文本" })
  @MaxLength(64, { message: "付款台账视图参数超出长度限制" })
  view?: string;

  @IsOptional()
  @IsStringOrNumber({ message: "页码格式不正确" })
  page?: string | number;

  @IsOptional()
  @IsStringOrNumber({ message: "每页条数格式不正确" })
  pageSize?: string | number;
}

export class SpotProcurementListQueryDto extends PagedLedgerQueryDto {
  @IsOptional()
  @IsString({ message: "零采列表视图参数必须是文本" })
  @MaxLength(64, { message: "零采列表视图参数超出长度限制" })
  view?: string;

  @IsOptional()
  @IsString({ message: "零采业务界面参数必须是文本" })
  @MaxLength(64, { message: "零采业务界面参数超出长度限制" })
  surface?: string;
}

export class SpotProcurementLedgerExportQueryDto extends LedgerExportQueryDto {
  @IsOptional()
  @IsString({ message: "零采列表视图参数必须是文本" })
  @MaxLength(64, { message: "零采列表视图参数超出长度限制" })
  view?: string;

  @IsOptional()
  @IsString({ message: "零采业务界面参数必须是文本" })
  @MaxLength(64, { message: "零采业务界面参数超出长度限制" })
  surface?: string;

  @IsOptional()
  @IsStringOrNumber({ message: "页码格式不正确" })
  page?: string | number;

  @IsOptional()
  @IsStringOrNumber({ message: "每页条数格式不正确" })
  pageSize?: string | number;
}

export class GeneralProcurementLedgerExportQueryDto extends LedgerExportQueryDto {
  @IsOptional()
  @IsString({ message: "采购范围筛选参数必须是文本" })
  @MaxLength(64, { message: "采购范围筛选参数超出长度限制" })
  scope?: string;

  @IsOptional()
  @IsString({ message: "综合采购视图参数必须是文本" })
  @MaxLength(64, { message: "综合采购视图参数超出长度限制" })
  view?: string;

  @IsOptional()
  @IsString({ message: "搜索词必须是文本" })
  @MaxLength(200, { message: "搜索词最多二百字" })
  search?: string;

  @IsOptional()
  @IsStringOrNumber({ message: "页码格式不正确" })
  page?: string | number;

  @IsOptional()
  @IsStringOrNumber({ message: "每页条数格式不正确" })
  pageSize?: string | number;
}

export class ExpenseClaimLedgerQueryDto extends PagedLedgerQueryDto {
  @IsOptional()
  @IsString({ message: "报销台账视图参数必须是文本" })
  @MaxLength(64, { message: "报销台账视图参数超出长度限制" })
  view?: string;

  @IsOptional()
  @IsString({ message: "报销单据类型筛选必须是文本" })
  @MaxLength(64, { message: "报销单据类型筛选超出长度限制" })
  claimType?: string;
}

export class ExpenseClaimLedgerExportQueryDto extends LedgerExportQueryDto {
  @IsOptional()
  @IsString({ message: "报销台账视图参数必须是文本" })
  @MaxLength(64, { message: "报销台账视图参数超出长度限制" })
  view?: string;

  @IsOptional()
  @IsString({ message: "报销单据类型筛选必须是文本" })
  @MaxLength(64, { message: "报销单据类型筛选超出长度限制" })
  claimType?: string;

  @IsOptional()
  @IsStringOrNumber({ message: "页码格式不正确" })
  page?: string | number;

  @IsOptional()
  @IsStringOrNumber({ message: "每页条数格式不正确" })
  pageSize?: string | number;
}

/**
 * 通用附件上传幂等键请求体（支持非 UUID 幂等键兼容既有业务调用与 Multipart 表单）。
 */
export class UploadAttachmentIdempotencyDto {
  @IsOptional()
  @IsString({ message: "文件上传幂等键必须是文本" })
  @MaxLength(200, { message: "文件上传幂等键长度不能超过二百字符" })
  idempotencyKey?: string;
}
