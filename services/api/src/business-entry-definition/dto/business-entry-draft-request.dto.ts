import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateNested
} from "class-validator";
import { BUSINESS_ENTRY_OPERATIONS } from "@jiangkong/shared-domain";

class BusinessEntrySubmissionTargetDto {
  @IsString({ message: "目标单据类型必须是文字" })
  @IsNotEmpty({ message: "目标单据类型不能为空" })
  entityType!: string;

  @IsString({ message: "目标单据编号必须是文字" })
  @IsNotEmpty({ message: "目标单据编号不能为空" })
  @IsOptional()
  entityId?: string;

  @IsString({ message: "新建目标标识必须是文字" })
  @IsNotEmpty({ message: "新建目标标识不能为空" })
  @IsOptional()
  createTarget?: string;
}

export class BusinessEntryDraftRequestDto {
  @IsOptional()
  @IsInt({ message: "填单模板版本必须是整数" })
  @Min(1, { message: "填单模板版本必须大于零" })
  definitionVersion?: number;

  @IsOptional()
  @IsInt({ message: "草稿版本必须是整数" })
  @Min(0, { message: "草稿版本不能小于零" })
  expectedRevision?: number;

  @IsOptional()
  @ValidateNested({ message: "提交目标信息必须是对象" })
  @Type(() => BusinessEntrySubmissionTargetDto)
  target?: BusinessEntrySubmissionTargetDto;

  @IsObject({ message: "表单填写内容必须是对象" })
  values!: Record<string, unknown>;

  @IsOptional()
  @IsIn(BUSINESS_ENTRY_OPERATIONS, { message: "填单操作类型不正确" })
  operation?: (typeof BUSINESS_ENTRY_OPERATIONS)[number];
}
