import { IsIn, IsInt, IsOptional, IsString, IsUUID, ValidateIf, MaxLength, Min } from "class-validator";

export class OperatingCostAttributionRequestDto {
  @IsString({ message: "请选择成本承担公司" })
  @MaxLength(100)
  companyEntityId!: string;

  @IsString({ message: "请填写归属确认原因" })
  @MaxLength(500)
  reason!: string;

  @IsString({ message: "缺少幂等键" })
  @MaxLength(100)
  idempotencyKey!: string;

  @ValidateIf((_input, value) => value !== undefined)
  @IsUUID("4", { message: "请选择有效的原费用现金分摊" })
  expenseCashCostLinkId?: string;
}

export class OperatingCostAttributionReviewDto {
  @IsIn(["confirm", "return"], { message: "请选择确认或退回" })
  decision!: "confirm" | "return";

  @IsInt({ message: "成本归属确认版本不正确" })
  @Min(1, { message: "成本归属确认版本不正确" })
  revision!: number;

  @IsOptional()
  @IsString({ message: "请填写原因" })
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsString({ message: "本人自审须确认密码" })
  @MaxLength(200)
  password?: string;
}

export class OperatingCostAttributionWithdrawDto {
  @IsOptional()
  @IsInt({ message: "成本归属确认版本不正确" })
  @Min(1, { message: "成本归属确认版本不正确" })
  revision?: number;

  @IsOptional()
  @IsString({ message: "撤回原因必须是文本" })
  @MaxLength(500, { message: "撤回原因最多 500 字" })
  reason?: string;
}

export class OperatingCostAttributionUpdateDraftDto {
  @IsString({ message: "请选择成本承担公司" })
  @MaxLength(100)
  companyEntityId!: string;

  @IsString({ message: "请填写归属确认原因" })
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsInt({ message: "成本归属草稿版本不正确" })
  @Min(1, { message: "成本归属草稿版本不正确" })
  revision?: number;
}

export class OperatingCostAttributionResubmitDto {
  @IsOptional()
  @IsString({ message: "请选择成本承担公司" })
  @MaxLength(100)
  companyEntityId?: string;

  @IsOptional()
  @IsString({ message: "请填写归属确认原因" })
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsInt({ message: "成本归属草稿版本不正确" })
  @Min(1, { message: "成本归属草稿版本不正确" })
  revision?: number;
}

export class OperatingCostAttributionAbandonDto {
  @IsOptional()
  @IsInt({ message: "成本归属草稿版本不正确" })
  @Min(1, { message: "成本归属草稿版本不正确" })
  revision?: number;

  @IsOptional()
  @IsString({ message: "放弃原因必须是文本" })
  @MaxLength(500, { message: "放弃原因最多 500 字" })
  reason?: string;
}
