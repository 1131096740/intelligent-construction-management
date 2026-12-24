import { IsArray, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";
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

export class CashierSubmitSimpleTakeoverDto {
  @IsStringOrNumber({ message: "期初已付/已收金额格式不正确" })
  historicalPaidYuan!: number | string;

  @IsOptional()
  @IsString({ message: "出纳备注必须是文本" })
  @MaxLength(500, { message: "出纳备注不能超过 500 字" })
  note?: string;

  @IsOptional()
  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  password?: string;

  @IsOptional()
  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword?: string;

  @IsOptional()
  @IsString({ message: "自复核说明必须是文本" })
  @MaxLength(1000, { message: "自复核说明超出长度限制" })
  selfReviewReason?: string;
}

export class CashierRejectSimpleTakeoverDto {
  @IsString({ message: "退回原因必须为文本" })
  @IsNotEmpty({ message: "请填写退回原因" })
  @MaxLength(1000, { message: "退回原因不能超过 1000 字" })
  reason!: string;
}

export class FinanceConfirmSimpleTakeoverDto {
  @IsOptional()
  @IsStringOrNumber({ message: "历史已结算金额格式不正确" })
  historicalSettledYuan?: number | string | null;

  @IsOptional()
  @IsStringOrNumber({ message: "历史已付金额格式不正确" })
  historicalPaidYuan?: number | string | null;

  @IsOptional()
  @IsStringOrNumber({ message: "期初已收票金额格式不正确" })
  historicalInvoicedYuan?: number | string | null;

  @IsOptional()
  @IsString({ message: "财务主管复核备注必须是文本" })
  @MaxLength(500, { message: "财务主管复核备注不能超过 500 字" })
  note?: string;

  @IsOptional()
  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  password?: string;

  @IsOptional()
  @IsString({ message: "确认密码必须是文本" })
  @MaxLength(256, { message: "确认密码超出长度限制" })
  confirmationPassword?: string;

  @IsOptional()
  @IsString({ message: "自复核说明必须是文本" })
  @MaxLength(1000, { message: "自复核说明超出长度限制" })
  selfReviewReason?: string;
}

export class FinanceRejectSimpleTakeoverDto {
  @IsString({ message: "退回原因必须为文本" })
  @IsNotEmpty({ message: "请填写退回原因" })
  @MaxLength(1000, { message: "退回原因不能超过 1000 字" })
  reason!: string;

  @IsOptional()
  @IsIn(["cashier", "applicant"], { message: "退回目标仅支持退回出纳或退回合同经办人" })
  returnTarget?: "cashier" | "applicant";
}

export class ContractReviewRejectSimpleTakeoverDto {
  @IsString({ message: "退回原因必须为文本" })
  @IsNotEmpty({ message: "请填写退回原因" })
  @MaxLength(1000, { message: "退回原因不能超过 1000 字" })
  reason!: string;

  @IsOptional()
  @IsIn(["applicant", "cashier"], { message: "退回目标仅支持退回合同经办人或退回出纳" })
  returnTarget?: "applicant" | "cashier";
}

export class WithdrawSimpleTakeoverDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须为文本" })
  @MaxLength(500, { message: "撤回原因不能超过 500 字" })
  reason?: string;
}

export class UpdateSimpleTakeoverHistoricalInvoicedDto {
  @IsOptional()
  @IsString({ message: "期初已收票金额（分）必须为整数字符串" })
  historicalInvoicedCents?: string;

  @IsOptional()
  @IsStringOrNumber({ message: "期初已收票金额（元）格式不正确" })
  historicalInvoicedYuan?: number | string | null;

  @IsString({ message: "补录/修改原因必须为文本" })
  @IsNotEmpty({ message: "请填写期初已收票补录或修改原因" })
  @MaxLength(500, { message: "补录/修改原因不能超过 500 字" })
  reason!: string;
}
