import { IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Min } from "class-validator";

export class BusinessEntryCreateTargetDto {
  @IsString({ message: "业务单据类型必须是文字" })
  @IsNotEmpty({ message: "业务单据类型不能为空" })
  entityType!: string;

  @IsOptional()
  @IsUUID("4", { message: "请求防重标识格式不正确" })
  idempotencyKey?: string;

  @IsOptional()
  @IsString({ message: "表单内容指纹必须是文字" })
  @IsNotEmpty({ message: "表单内容指纹不能为空" })
  fingerprint?: string;

  @IsOptional()
  @IsString({ message: "填单模板标识必须是文字" })
  @IsNotEmpty({ message: "填单模板标识不能为空" })
  definitionKey?: string;

  @IsOptional()
  @IsInt({ message: "填单模板版本必须是整数" })
  @Min(1, { message: "填单模板版本必须大于零" })
  definitionVersion?: number;
}
