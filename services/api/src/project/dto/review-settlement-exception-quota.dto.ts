import { IsIn, IsString, ValidateIf } from "class-validator";
import { IsRequiredText } from "../../validation/static-field-validation";

export class ReviewSettlementExceptionQuotaDto {
  @IsIn(["approve", "reject", "return_to_previous", "reject_previous"], { message: "审批决定不正确" })
  decision!: "approve" | "reject" | "return_to_previous" | "reject_previous";

  @IsRequiredText({
    requiredMessage: "请输入当前登录密码",
    typeMessage: "当前登录密码必须是文字",
    blankMessage: "请输入当前登录密码"
  })
  confirmationPassword!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "审批意见必须是文字" })
  comment?: string;
}
