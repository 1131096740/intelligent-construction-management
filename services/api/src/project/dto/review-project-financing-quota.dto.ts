import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Min, ValidateIf } from "class-validator";
import {
  IsMaxUnicodeTextLength,
  IsRequiredText
} from "../../validation/static-field-validation";

export class ReviewProjectFinancingQuotaDto {
  @IsUUID("4", { message: "审批 actionId 必须是 UUIDv4" })
  actionId!: string;

  @Matches(/^[a-f0-9]{64}$/u, { message: "审批生命周期令牌无效" })
  expectedLifecycleToken!: string;

  @IsIn(["approve", "reject", "return_to_previous", "reject_previous"], { message: "审批决定不正确" })
  decision!: "approve" | "reject" | "return_to_previous" | "reject_previous";

  @IsOptional()
  @IsInt({ message: "审批节点序号必须是整数" })
  @Min(0, { message: "审批节点序号不能小于 0" })
  expectedNodeIndex?: number;

  @IsRequiredText({
    requiredMessage: "请输入当前登录密码",
    typeMessage: "当前登录密码必须是文字",
    blankMessage: "请输入当前登录密码"
  })
  confirmationPassword!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "审批意见必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "审批意见不能超过 500 个字符" })
  comment?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "自审原因必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "自审原因不能超过 500 个字符" })
  selfReviewReason?: string;
}
