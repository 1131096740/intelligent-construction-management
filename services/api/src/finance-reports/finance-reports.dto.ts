import { Transform } from "class-transformer";
import { IsIn, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { IsStringOrBoolean } from "../validation/dto-input-helpers";

const trimOptionalText = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

export const PROJECTS_OVERVIEW_MODES = [
  "all",
  "external_construction_enterprise",
  "self_operated_general_contractor",
  "self_operated"
] as const;

export type ProjectsOverviewModeFilter = (typeof PROJECTS_OVERVIEW_MODES)[number];

export class QueryCounterpartiesReportDto {
  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "关键词必须是文本" })
  @MaxLength(200, { message: "关键词最多二百字" })
  keyword?: string;

  @IsOptional()
  @IsStringOrBoolean({ message: "仅看有余额参数格式不正确" })
  onlyWithBalance?: string | boolean;
}

export class QueryCounterpartyDetailDto {
  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "往来单位标识必须是文本" })
  @MaxLength(300, { message: "往来单位标识过长" })
  counterpartyKey?: string;
}

export class QueryProjectsOverviewReportDto {
  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "关键词必须是文本" })
  @MaxLength(200, { message: "关键词最多二百字" })
  keyword?: string;

  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "承接模式参数必须是文本" })
  @IsIn([...PROJECTS_OVERVIEW_MODES, ""], {
    message:
      "承接模式仅支持 all、external_construction_enterprise 或 self_operated_general_contractor"
  })
  mode?: string;
}

export class QueryCompanyOverheadReportDto {
  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "年份参数必须是文本" })
  @Matches(/^(?:\d{4})?$/u, { message: "年份须为 4 位数字（如 2026）" })
  year?: string;

  @IsOptional()
  @Transform(trimOptionalText)
  @IsString({ message: "月份参数必须是文本" })
  @Matches(/^(?:0?[1-9]|1[0-2])?$/u, { message: "月份须为 1 至 12 之间的整数" })
  month?: string;
}
