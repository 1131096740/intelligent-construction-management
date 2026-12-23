import { IsOptional, IsString, MaxLength } from "class-validator";

export class AbandonProjectExpenseDraftDto {
  @IsOptional()
  @IsString({ message: "预期项目支出版本格式不正确" })
  expectedExpenseUpdatedAt?: string;

  @IsOptional()
  @IsString({ message: "放弃原因必须是文字" })
  @MaxLength(500, { message: "放弃原因不能超过 500 个字符" })
  reason?: string;
}
