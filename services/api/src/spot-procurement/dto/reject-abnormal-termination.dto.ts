import { IsString, MinLength } from "class-validator";

export class RejectAbnormalTerminationDto {
  @IsString({ message: "驳回原因必须是文本" })
  @MinLength(1, { message: "请填写驳回异常终止的原因" })
  reason!: string;
}
