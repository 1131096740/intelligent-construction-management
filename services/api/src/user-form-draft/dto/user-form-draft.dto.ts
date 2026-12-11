import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested
} from "class-validator";
import {
  USER_FORM_DRAFT_FORM_KEYS,
  USER_FORM_DRAFT_MAX_ATTACHMENTS,
  USER_FORM_DRAFT_SLOT_KEY_PATTERN,
  type UserFormDraftFormKey
} from "../user-form-draft.constants";

export class UserFormDraftAttachmentInputDto {
  @IsString({ message: "附件槽位标识必须是字符串" })
  @Matches(USER_FORM_DRAFT_SLOT_KEY_PATTERN, {
    message: "附件槽位标识格式不正确"
  })
  slotKey!: string;

  @IsString({ message: "附件文件标识必须是字符串" })
  @IsNotEmpty({ message: "附件文件标识不能为空" })
  @MaxLength(128, { message: "附件文件标识过长" })
  fileId!: string;
}

export class CreateUserFormDraftDto {
  @IsString({ message: "表单类型必须是字符串" })
  @IsIn(USER_FORM_DRAFT_FORM_KEYS, { message: "不支持的草稿表单类型" })
  formKey!: UserFormDraftFormKey;

  @IsOptional()
  @IsInt({ message: "草稿结构版本号必须是整数" })
  @Min(1, { message: "草稿结构版本号不能小于 1" })
  schemaVersion?: number;

  @IsString({ message: "草稿标题必须是字符串" })
  @MaxLength(200, { message: "草稿标题长度不能超过 200 个字符" })
  title!: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString({ message: "金额摘要必须是字符串" })
  @MaxLength(64, { message: "金额摘要长度不能超过 64 个字符" })
  amountText?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString({ message: "项目标识必须是字符串" })
  @MaxLength(128, { message: "项目标识长度不能超过 128 个字符" })
  projectId?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString({ message: "范围标识必须是字符串" })
  @MaxLength(128, { message: "范围标识长度不能超过 128 个字符" })
  scopeKey?: string | null;

  @IsObject({ message: "草稿内容必须是对象" })
  payload!: Record<string, unknown>;

  @IsOptional()
  @IsArray({ message: "草稿附件列表必须是数组" })
  @ArrayMaxSize(USER_FORM_DRAFT_MAX_ATTACHMENTS, {
    message: "单条草稿最多关联 50 个附件"
  })
  @ValidateNested({ each: true })
  @Type(() => UserFormDraftAttachmentInputDto)
  attachments?: UserFormDraftAttachmentInputDto[];
}

export class UpdateUserFormDraftDto {
  @IsInt({ message: "预期版本号必须是整数" })
  @Min(1, { message: "预期版本号不能小于 1" })
  expectedRevision!: number;

  @IsOptional()
  @IsInt({ message: "草稿结构版本号必须是整数" })
  @Min(1, { message: "草稿结构版本号不能小于 1" })
  schemaVersion?: number;

  @IsOptional()
  @IsString({ message: "草稿标题必须是字符串" })
  @MaxLength(200, { message: "草稿标题长度不能超过 200 个字符" })
  title?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString({ message: "金额摘要必须是字符串" })
  @MaxLength(64, { message: "金额摘要长度不能超过 64 个字符" })
  amountText?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString({ message: "项目标识必须是字符串" })
  @MaxLength(128, { message: "项目标识长度不能超过 128 个字符" })
  projectId?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString({ message: "范围标识必须是字符串" })
  @MaxLength(128, { message: "范围标识长度不能超过 128 个字符" })
  scopeKey?: string | null;

  @IsOptional()
  @IsObject({ message: "草稿内容必须是对象" })
  payload?: Record<string, unknown>;

  @IsOptional()
  @IsArray({ message: "草稿附件列表必须是数组" })
  @ArrayMaxSize(USER_FORM_DRAFT_MAX_ATTACHMENTS, {
    message: "单条草稿最多关联 50 个附件"
  })
  @ValidateNested({ each: true })
  @Type(() => UserFormDraftAttachmentInputDto)
  attachments?: UserFormDraftAttachmentInputDto[];
}

export class ListUserFormDraftsQueryDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== undefined && value !== null && value !== "")
  @IsString({ message: "表单类型必须是字符串" })
  @IsIn(USER_FORM_DRAFT_FORM_KEYS, { message: "不支持的草稿表单类型" })
  formKey?: UserFormDraftFormKey;

  @IsOptional()
  @ValidateIf((_, value) => value !== undefined && value !== null && value !== "")
  @IsString({ message: "范围标识必须是字符串" })
  @MaxLength(128, { message: "范围标识长度不能超过 128 个字符" })
  scopeKey?: string;
}
