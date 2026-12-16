import { IsRequiredText } from "../../validation/static-field-validation";

export class VoidProjectAffiliateContractFactDto {
  @IsRequiredText({
    requiredMessage: "请输入当前登录密码",
    typeMessage: "当前登录密码必须是文字",
    blankMessage: "请输入当前登录密码"
  })
  confirmationPassword!: string;

  @IsRequiredText({
    requiredMessage: "请填写作废原因",
    typeMessage: "作废原因必须是文字",
    blankMessage: "请填写作废原因"
  })
  voidReason!: string;
}
