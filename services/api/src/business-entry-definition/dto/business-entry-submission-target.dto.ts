import { IsInt, IsNotEmpty, IsString, IsUUID, Min } from "class-validator";

export class BusinessEntrySubmissionTargetDto {
  @IsString({ message: "业务单据类型必须是文字" })
  @IsNotEmpty({ message: "业务单据类型不能为空" })
  entityType!: string;

  @IsString({ message: "提交校验凭据必须是文字" })
  @IsNotEmpty({ message: "提交校验凭据不能为空" })
  probe!: string;

  @IsUUID("4", { message: "提交防重标识格式不正确" })
  idempotencyKey!: string;

  @IsString({ message: "表单内容指纹必须是文字" })
  @IsNotEmpty({ message: "表单内容指纹不能为空" })
  fingerprint!: string;

  @IsString({ message: "填单模板标识必须是文字" })
  @IsNotEmpty({ message: "填单模板标识不能为空" })
  definitionKey!: string;

  @IsInt({ message: "填单模板版本必须是整数" })
  @Min(1, { message: "填单模板版本必须大于零" })
  definitionVersion!: number;
}
