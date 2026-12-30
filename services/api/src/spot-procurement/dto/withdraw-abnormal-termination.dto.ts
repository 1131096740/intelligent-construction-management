import { IsOptional, IsString } from "class-validator";

export class WithdrawAbnormalTerminationDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须是文本" })
  reason?: string;
}
