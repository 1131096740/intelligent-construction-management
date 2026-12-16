import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength
} from "class-validator";

export class SubmitSimpleTakeoverOpeningPaidCorrectionDto {
  @IsString({ message: "更正后的历史已付/已收金额必须按分填写为非负整数字符串" })
  @Matches(/^(?:0|[1-9]\d*)$/u, {
    message: "更正后的历史已付/已收金额必须按分填写为非负整数"
  })
  correctedHistoricalPaidCents!: string;

  @IsString({ message: "更正原因必须为文本" })
  @IsNotEmpty({ message: "请填写更正原因" })
  @MaxLength(500, { message: "更正原因不能超过 500 字" })
  reason!: string;

  @IsUUID("4", { message: "请先上传更正依据附件" })
  attachmentFileId!: string;

  @IsString({ message: "更正申请幂等键必须为文本" })
  @MinLength(8, { message: "更正申请幂等键长度不能少于 8 位" })
  @MaxLength(128, { message: "更正申请幂等键长度不能超过 128 位" })
  applicationIdempotencyKey!: string;
}

export class ReviewSimpleTakeoverOpeningPaidCorrectionDto {
  @IsIn(["approve", "reject"], { message: "复核决定仅支持通过（approve）或驳回（reject）" })
  decision!: "approve" | "reject";

  @IsOptional()
  @IsString({ message: "复核意见必须为文本" })
  @MaxLength(500, { message: "复核意见不能超过 500 字" })
  reviewComment?: string;

  @IsOptional()
  @IsString({ message: "当前登录密码必须为文本" })
  confirmationPassword?: string;

  @IsOptional()
  @IsString({ message: "自审原因必须为文本" })
  @MaxLength(500, { message: "自审原因不能超过 500 字" })
  selfReviewReason?: string;
}
