import { IsOptional, IsString, MaxLength } from "class-validator";

export class CloseSpotProcurementDto {
  @IsOptional()
  @IsString({ message: "办结说明必须是文字" })
  @MaxLength(300, { message: "办结说明不能超过 300 个字符" })
  reason?: string;
}
