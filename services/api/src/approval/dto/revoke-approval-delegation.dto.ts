import { IsOptional, IsString, MaxLength } from "class-validator";

export class RevokeApprovalDelegationDto {
  @IsOptional()
  @IsString({ message: "撤销原因必须是文字" })
  @MaxLength(500, { message: "撤销原因最多填写 500 个字" })
  reason?: string;
}
