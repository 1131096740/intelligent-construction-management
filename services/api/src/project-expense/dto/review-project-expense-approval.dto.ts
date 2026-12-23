import { IsISO8601, IsIn, IsInt, IsOptional, IsString, Min, ValidateIf } from "class-validator";
import {
  IsCanonicalMoneyText,
  IsMaxUnicodeTextLength,
  IsRequiredText
} from "../../validation/static-field-validation";

export class ReviewProjectExpenseApprovalDto {
  @IsIn(["approve", "reject", "return_to_previous", "reject_previous"], { message: "审批决定不正确" })
  decision!: "approve" | "reject" | "return_to_previous" | "reject_previous";

  @IsRequiredText({
    requiredMessage: "缺少预期项目支出版本",
    typeMessage: "预期项目支出版本格式不正确",
    blankMessage: "预期项目支出版本格式不正确"
  })
  @IsISO8601({}, { message: "预期项目支出版本格式不正确" })
  expectedExpenseUpdatedAt!: string;

  @IsRequiredText({
    requiredMessage: "缺少预期审批实例",
    typeMessage: "预期审批实例格式不正确",
    blankMessage: "预期审批实例不能空白"
  })
  expectedApprovalInstanceId!: string;

  @IsOptional()
  @IsInt({ message: "预期审批节点必须是整数" })
  @Min(0, { message: "预期审批节点不能小于 0" })
  expectedNodeIndex?: number;

  @IsRequiredText({
    requiredMessage: "缺少预期审批版本",
    typeMessage: "预期审批版本格式不正确",
    blankMessage: "预期审批版本格式不正确"
  })
  @IsISO8601({}, { message: "预期审批版本格式不正确" })
  expectedApprovalUpdatedAt!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsCanonicalMoneyText({
    typeMessage: "审批金额格式不正确",
    formatMessage: "审批金额必须按分填写为 0 或更大的整数"
  })
  approvedAmountCents?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "审批意见必须是文字" })
  comment?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "自审原因必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "自审原因不能超过 500 个字符" })
  selfReviewReason?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "当前密码必须是文字" })
  @IsMaxUnicodeTextLength({ max: 256, message: "当前密码格式不正确" })
  confirmationPassword?: string;
}
