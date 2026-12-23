import { IsOptional, IsString, MaxLength } from "class-validator";
import { IsOptionalNonBlankText } from "../../validation/static-field-validation";

export class WithdrawPaymentApprovalDto {
  @IsOptionalNonBlankText({ typeMessage: "审批轮次必须是文字", blankMessage: "审批轮次不能为空白" })
  expectedApprovalInstanceId?: string;

  @IsOptional()
  @IsString({ message: "撤回原因必须是文字" })
  @MaxLength(500, { message: "撤回原因不能超过 500 字" })
  reason?: string;
}
