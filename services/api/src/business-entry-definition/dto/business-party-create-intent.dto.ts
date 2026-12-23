import { IsNotEmpty, IsString, IsUUID, Matches } from "class-validator";

export class BusinessPartyCreateIntentDto {
  @IsUUID("4", { message: "提交防重标识格式不正确" })
  idempotencyKey!: string;

  @IsString({ message: "客商内容指纹必须是文字" })
  @Matches(/^[0-9a-f]{64}$/iu, { message: "客商内容指纹格式不正确" })
  fingerprint!: string;
}

export class BusinessPartySubmissionIntentDto extends BusinessPartyCreateIntentDto {
  @IsString({ message: "提交校验凭据必须是文字" })
  @IsNotEmpty({ message: "提交校验凭据不能为空" })
  probe!: string;
}
