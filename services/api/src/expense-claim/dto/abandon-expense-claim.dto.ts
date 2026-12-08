import { IsISO8601, IsNotEmpty, IsString, MaxLength } from "class-validator";

export class AbandonExpenseClaimDto {
  @IsISO8601({}, { message: "单据版本时间格式不正确，请刷新后重试" })
  expectedUpdatedAt!: string;

  @IsString({ message: "放弃原因必须为文本" })
  @IsNotEmpty({ message: "请填写放弃申请的原因" })
  @MaxLength(500, { message: "放弃原因不能超过 500 字" })
  reason!: string;
}
