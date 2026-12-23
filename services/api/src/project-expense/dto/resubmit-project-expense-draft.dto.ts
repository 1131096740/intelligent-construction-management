import { IsOptional, IsString } from "class-validator";

export class ResubmitProjectExpenseDraftDto {
  @IsOptional()
  @IsString({ message: "预期项目支出版本格式不正确" })
  expectedExpenseUpdatedAt?: string;
}
