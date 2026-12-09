import { IsOptional, IsString } from "class-validator";
import { IsRequiredText } from "../../validation/static-field-validation";

export class ConfirmProjectOwnerContractDto {
  @IsRequiredText({
    requiredMessage: "请输入当前登录密码",
    typeMessage: "当前登录密码必须是文字",
    blankMessage: "请输入当前登录密码"
  })
  confirmationPassword!: string;

  @IsOptional()
  @IsString({ message: "主管自确认说明必须是文字" })
  selfConfirmReason?: string;
}
