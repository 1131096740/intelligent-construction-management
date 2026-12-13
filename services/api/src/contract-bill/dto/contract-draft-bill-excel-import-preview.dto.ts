import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from "class-validator";
import type { ContractDraftBillExcelImportPreviewDto } from "../contract-bill-excel.service";

export class ContractDraftBillExcelImportPreviewBodyDto
  implements ContractDraftBillExcelImportPreviewDto
{
  @IsString({ message: "文件标识必须是文本" })
  @MaxLength(128, { message: "文件标识超出长度限制" })
  fileId!: string;

  @IsOptional()
  @IsIn(["append", "replace"], { message: "请选择追加或替换导入方式" })
  mode?: "append" | "replace";

  @IsOptional()
  @IsInt({ message: "数值协议版本必须是整数" })
  @Min(1, { message: "数值协议版本必须是正整数" })
  numericProtocolVersion?: number;
}
