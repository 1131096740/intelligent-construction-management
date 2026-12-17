import { Transform } from "class-transformer";
import { IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { IsStringOrBoolean } from "../validation/dto-input-helpers";

const trimOptionalText = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

export class QueryInternalBankLedgerDto {
  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "截止日期必须是文本" })
  @Matches(/^(?:\d{4}-\d{2}-\d{2})?$/u, { message: "截止日期须为 YYYY-MM-DD 格式" })
  asOfDate?: string;

  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "关键词必须是文本" })
  @MaxLength(200, { message: "关键词最多二百字" })
  keyword?: string;

  @IsOptional()
  @IsStringOrBoolean({ message: "仅看有余缺项目参数格式不正确" })
  onlyWithPosition?: string | boolean;
}

export class QueryInternalBankProjectFlowsDto {
  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "截止日期必须是文本" })
  @Matches(/^(?:\d{4}-\d{2}-\d{2})?$/u, { message: "截止日期须为 YYYY-MM-DD 格式" })
  asOfDate?: string;
}
