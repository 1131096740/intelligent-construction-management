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
import { IsRequiredText } from "../../validation/static-field-validation";

export class DownloadApprovalFormDto {
  @IsOptional()
  @IsString({ message: "确认密码必须是文字" })
  @MaxLength(256, { message: "确认密码长度超出限制" })
  confirmationPassword?: string;

  @IsOptional()
  @IsString({ message: "下载原因必须是文字" })
  @MaxLength(500, { message: "下载原因不能超过 500 个字符" })
  downloadReason?: string;

  @IsOptional()
  @IsString({ message: "预期审批实例标识必须是文字" })
  @MaxLength(128, { message: "预期审批实例标识超出长度限制" })
  expectedApprovalInstanceId?: string;

  @IsOptional()
  @IsIn(["inline", "attachment"], {
    message: "下载展示方式只能为在线预览或附件下载"
  })
  disposition?: "inline" | "attachment";
}

export class BatchMergeApprovalFormItemDto {
  @IsRequiredText({
    requiredMessage: "业务单据类型必填",
    typeMessage: "业务单据类型必须是文字",
    blankMessage: "业务单据类型不能为空白"
  })
  @MaxLength(128, { message: "业务单据类型超出长度限制" })
  businessType!: string;

  @IsRequiredText({
    requiredMessage: "业务单据编号必填",
    typeMessage: "业务单据编号必须是文字",
    blankMessage: "业务单据编号不能为空白"
  })
  @MaxLength(128, { message: "业务单据编号超出长度限制" })
  businessId!: string;

  @IsRequiredText({
    requiredMessage: "预期审批实例标识必填",
    typeMessage: "预期审批实例标识必须是文字",
    blankMessage: "预期审批实例标识不能为空白"
  })
  @MaxLength(128, { message: "预期审批实例标识超出长度限制" })
  expectedApprovalInstanceId!: string;
}

export class BatchMergeApprovalFormsDto {
  @IsOptional()
  @IsArray({ message: "批量合并单据列表必须是数组" })
  @ArrayMaxSize(200, { message: "单次最多合并二百份审批表" })
  @ValidateNested({ each: true })
  @Type(() => BatchMergeApprovalFormItemDto)
  items?: BatchMergeApprovalFormItemDto[];
}
