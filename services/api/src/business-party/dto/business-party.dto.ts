import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  ValidateIf,
  ValidateNested
} from "class-validator";
import {
  IsIntegerInRange,
  IsRequiredText
} from "../../validation/static-field-validation";

export const BUSINESS_PARTY_ATTACHMENT_CATEGORIES = [
  "business_license",
  "bank_account",
  "legal_id",
  "authorization",
  "qualification",
  "other"
] as const;

export type BusinessPartyAttachmentCategory =
  (typeof BUSINESS_PARTY_ATTACHMENT_CATEGORIES)[number];

export class BusinessPartyAttachmentDto {
  @IsIn(BUSINESS_PARTY_ATTACHMENT_CATEGORIES, {
    message: "合作单位附件类型不正确"
  })
  category!: BusinessPartyAttachmentCategory;

  @IsRequiredText({
    requiredMessage: "合作单位附件文件编号不能为空",
    typeMessage: "合作单位附件文件编号必须是文字",
    blankMessage: "合作单位附件文件编号不能为空白"
  })
  fileId!: string;

  @IsRequiredText({
    requiredMessage: "合作单位附件名称不能为空",
    typeMessage: "合作单位附件名称必须是文字",
    blankMessage: "合作单位附件名称不能为空白"
  })
  name!: string;

  @IsOptional()
  @IsString({ message: "合作单位附件有效期必须是文字" })
  validUntil?: string;
}

export class BusinessPartySnapshotDto {
  @IsOptional()
  @IsIn(["organization"], { message: "合作单位类型不正确" })
  type?: "organization";

  @IsRequiredText({
    requiredMessage: "请填写合作单位名称",
    typeMessage: "合作单位名称必须是文字",
    blankMessage: "请填写合作单位名称"
  })
  name!: string;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString({ message: "统一社会信用代码必须是文字" })
  unifiedSocialCreditCode?: string;

  @IsOptional()
  @IsArray({ message: "合作单位分类标签必须是数组" })
  @ArrayMaxSize(20, { message: "合作单位分类标签数量不能超过 20 个" })
  @IsString({ each: true, message: "合作单位分类标签必须是文字" })
  categories?: string[];

  @IsOptional()
  @IsString({ message: "法定代表人必须是文字" })
  legalRepresentative?: string;

  @IsOptional()
  @IsString({ message: "注册地址必须是文字" })
  address?: string;

  @IsOptional()
  @IsString({ message: "联系人姓名必须是文字" })
  contactName?: string;

  @IsOptional()
  @IsString({ message: "联系电话必须是文字" })
  contactPhone?: string;

  @IsOptional()
  @IsArray({ message: "合作单位附件必须是数组" })
  @ArrayMaxSize(50, { message: "合作单位附件数量不能超过 50 个" })
  @ValidateNested({ each: true })
  @Type(() => BusinessPartyAttachmentDto)
  attachments?: BusinessPartyAttachmentDto[];
}

export class CreateBusinessPartyDto extends BusinessPartySnapshotDto {}

export class UpdateBusinessPartyDto extends BusinessPartySnapshotDto {
  @IsIntegerInRange({
    min: 0,
    max: 2_147_483_647,
    typeMessage: "请刷新合作单位资料后重新提交",
    rangeMessage: "请刷新合作单位资料后重新提交"
  })
  expectedVersionNo!: number;
}

export class BusinessPartyCreateTargetDto {
  @IsRequiredText({
    requiredMessage: "合作单位创建实体类型不能为空",
    typeMessage: "合作单位创建实体类型必须是文字",
    blankMessage: "合作单位创建实体类型不能为空白"
  })
  entityType!: string;

  @IsRequiredText({
    requiredMessage: "合作单位创建目标令牌不能为空",
    typeMessage: "合作单位创建目标令牌必须是文字",
    blankMessage: "合作单位创建目标令牌不能为空白"
  })
  createTarget!: string;
}

export class BusinessPartyCreateIntentDto {
  @IsObject({ message: "合作单位创建目标格式不正确" })
  @ValidateNested()
  @Type(() => BusinessPartyCreateTargetDto)
  target!: BusinessPartyCreateTargetDto;

  @IsRequiredText({
    requiredMessage: "合作单位定义标识不能为空",
    typeMessage: "合作单位定义标识必须是文字",
    blankMessage: "合作单位定义标识不能为空白"
  })
  definitionKey!: string;

  @IsIntegerInRange({
    min: 1,
    max: 2_147_483_647,
    typeMessage: "合作单位定义版本必须是整数",
    rangeMessage: "合作单位定义版本必须大于 0"
  })
  definitionVersion!: number;

  @IsRequiredText({
    requiredMessage: "合作单位幂等键不能为空",
    typeMessage: "合作单位幂等键必须是文字",
    blankMessage: "合作单位幂等键不能为空白"
  })
  idempotencyKey!: string;

  @IsObject({ message: "合作单位创建内容必须是对象" })
  @ValidateNested()
  @Type(() => CreateBusinessPartyDto)
  values!: CreateBusinessPartyDto;
}

export class UpdateBusinessPartyStatusDto {
  @IsBoolean({ message: "请选择合作单位启用或停用状态" })
  isActive!: boolean;
}

export interface AddContractPartyDto {
  roleKey:
    | "party_a"
    | "party_b"
    | "party_c"
    | "guarantor"
    | "consortium_member"
    | "other";
  businessPartyVersionId?: string;
  snapshot?: BusinessPartySnapshotDto;
}

export class SaveContractDraftPartyDto {
  @IsRequiredText({
    requiredMessage: "合同主体位置不能为空",
    typeMessage: "合同主体位置必须是文字",
    blankMessage: "合同主体位置不能为空白"
  })
  roleKey!: string;

  @IsIntegerInRange({
    min: 0,
    max: 2_147_483_647,
    typeMessage: "合同主体顺序必须是整数",
    rangeMessage: "合同主体顺序必须大于等于 0"
  })
  displayOrder!: number;

  @IsOptional()
  @IsRequiredText({
    requiredMessage: "主体版本编号不能为空",
    typeMessage: "主体版本编号必须是文字",
    blankMessage: "主体版本编号不能为空白"
  })
  businessPartyVersionId?: string;

  @IsObject({ message: "合同主体快照必须是对象" })
  snapshot!: Record<string, unknown>;
}
