import { IsArray, IsOptional, IsString, MaxLength } from "class-validator";
import {
  ExportSimpleBillDto,
  SimpleContractMutationBaseDto
} from "../../contract-html-document/dto/contract-simple-workbench.dto";
import { IsStringOrNumber } from "../../validation/dto-input-helpers";

export class CreateSimpleTakeoverDto extends SimpleContractMutationBaseDto {
  @IsString({ message: "请选择所属项目" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId!: string;

  @IsOptional()
  @IsStringOrNumber({ message: "历史已结算金额格式不正确" })
  historicalSettledYuan?: number | string | null;

  @IsOptional()
  @IsStringOrNumber({ message: "历史已付金额格式不正确" })
  historicalPaidYuan?: number | string | null;

  @IsOptional()
  @IsArray({ message: "已签扫描件列表必须是数组" })
  @IsString({ each: true, message: "扫描件标识必须是文本" })
  signedScanIds?: string[];

  @IsOptional()
  @IsString({ message: "原合同类型标识必须是文本" })
  @MaxLength(64, { message: "原合同类型标识超出长度限制" })
  originalContractTypeKey?: string;
}

export class SaveSimpleTakeoverDto extends SimpleContractMutationBaseDto {
  @IsOptional()
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string;

  @IsOptional()
  @IsStringOrNumber({ message: "历史已结算金额格式不正确" })
  historicalSettledYuan?: number | string | null;

  @IsOptional()
  @IsStringOrNumber({ message: "历史已付金额格式不正确" })
  historicalPaidYuan?: number | string | null;

  @IsOptional()
  @IsArray({ message: "已签扫描件列表必须是数组" })
  @IsString({ each: true, message: "扫描件标识必须是文本" })
  signedScanIds?: string[];

  @IsOptional()
  @IsString({ message: "原合同类型标识必须是文本" })
  @MaxLength(64, { message: "原合同类型标识超出长度限制" })
  originalContractTypeKey?: string;
}

export class ExportSimpleTakeoverBillDto extends ExportSimpleBillDto {}

export class FinanceConfirmSimpleTakeoverDto {
  @IsOptional()
  @IsStringOrNumber({ message: "历史已结算金额格式不正确" })
  historicalSettledYuan?: number | string | null;

  @IsOptional()
  @IsStringOrNumber({ message: "历史已付金额格式不正确" })
  historicalPaidYuan?: number | string | null;

  @IsOptional()
  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword?: string;

  @IsOptional()
  @IsString({ message: "自复核说明必须是文本" })
  @MaxLength(1000, { message: "自复核说明超出长度限制" })
  selfReviewReason?: string;
}
