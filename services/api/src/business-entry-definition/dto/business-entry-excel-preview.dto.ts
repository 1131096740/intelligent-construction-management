import { Type } from "class-transformer";
import { IsInt, IsNotEmpty, IsOptional, IsString, Min } from "class-validator";

export class BusinessEntryExcelPreviewDto {
  @Type(() => Number)
  @IsInt({ message: "填单模板版本必须是整数" })
  @Min(1, { message: "填单模板版本必须大于零" })
  definitionVersion!: number;

  @IsString({ message: "导入目标单据类型必须是文字" })
  @IsNotEmpty({ message: "导入目标单据类型不能为空" })
  targetEntityType!: string;

  @IsString({ message: "导入目标单据编号必须是文字" })
  @IsNotEmpty({ message: "导入目标单据编号不能为空" })
  @IsOptional()
  targetEntityId?: string;

  @IsString({ message: "导入目标标识必须是文字" })
  @IsNotEmpty({ message: "导入目标标识不能为空" })
  @IsOptional()
  targetCreateTarget?: string;
}
