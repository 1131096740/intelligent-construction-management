import { Transform } from "class-transformer";
import { IsIn, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { IsStringOrBoolean } from "../validation/dto-input-helpers";
import { FUND_ACCOUNT_LEDGER_BUSINESS_KIND_FILTER_VALUES } from "./fund-account-ledger-excel";

const trimOptionalText = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

export class ExportFundAccountLedgerQueryDto {
  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "资金账户筛选项必须是文本" })
  @MaxLength(200, { message: "资金账户筛选项超出长度限制" })
  scopeKey?: string;

  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "开始日期必须是文本" })
  @Matches(/^(?:\d{4}-\d{2}-\d{2})?$/u, { message: "开始日期须为 YYYY-MM-DD 格式" })
  dateFrom?: string;

  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "结束日期必须是文本" })
  @Matches(/^(?:\d{4}-\d{2}-\d{2})?$/u, { message: "结束日期须为 YYYY-MM-DD 格式" })
  dateTo?: string;

  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "收支方向筛选项必须是文本" })
  @IsIn(["", "inflow", "outflow"], { message: "收支方向筛选项不正确" })
  direction?: "" | "inflow" | "outflow";

  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "业务类型筛选项必须是文本" })
  @MaxLength(64, { message: "业务类型筛选项超出长度限制" })
  @IsIn(FUND_ACCOUNT_LEDGER_BUSINESS_KIND_FILTER_VALUES, {
    message: "业务类型筛选项不正确"
  })
  businessKindGroup?: string;

  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "关键词必须是文本" })
  @MaxLength(200, { message: "关键词最多二百字" })
  keyword?: string;

  @IsOptional()
  @IsStringOrBoolean({ message: "是否含未生效记录参数格式不正确" })
  includeNonEffective?: string | boolean;

  @IsOptional()
  @IsStringOrBoolean({ message: "是否含已含期初记录参数格式不正确" })
  includeOpeningIncluded?: string | boolean;
}
