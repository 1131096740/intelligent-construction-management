import { IsIn, IsOptional, IsString, ValidateIf } from "class-validator";
import { IsMaxUnicodeTextLength } from "../../validation/static-field-validation";

export class AdjustExpenseClaimPaymentSubjectDto {
  @IsOptional()
  @IsIn(["company", "public_cash", "pending"], { message: "拟付款主体类型不正确" })
  paymentSubjectKind?: "company" | "public_cash" | "pending";

  @ValidateIf((input: AdjustExpenseClaimPaymentSubjectDto) => (input.paymentSubjectKind ?? "company") === "company")
  @IsString({ message: "实际付款主体不能为空" })
  @IsMaxUnicodeTextLength({ max: 100, message: "实际付款主体格式不正确" })
  companyEntityId?: string | null;

  @IsOptional()
  @IsIn(["keep", "project"], { message: "成本归属调整方式不正确" })
  costBearingScope?: "keep" | "project";

  @IsString({ message: "调整原因必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "调整原因不能超过 500 个字符" })
  reason!: string;
}
