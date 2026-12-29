import { IsString, MaxLength, MinLength } from "class-validator";

export class VoidRemainingPaymentDto {
  @IsString({ message: "请填写作废剩余未付原因" })
  @MinLength(2, { message: "作废原因至少填写 2 个字" })
  @MaxLength(500, { message: "作废原因最多五百字" })
  reason!: string;

  @IsString({ message: "作废剩余未付必须输入本人当前登录密码二次确认" })
  @MinLength(1, { message: "作废剩余未付必须输入本人当前登录密码二次确认" })
  @MaxLength(256, { message: "密码格式不正确" })
  confirmationPassword!: string;
}
