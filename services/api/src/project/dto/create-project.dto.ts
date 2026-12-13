import { IsInt, IsOptional, IsString, MaxLength, Min } from "class-validator";

export class CreateProjectDto {
  @IsString({ message: "项目编号必须是文字" })
  @MaxLength(128, { message: "项目编号不能超过 128 个字符" })
  code!: string;

  @IsString({ message: "项目名称必须是文字" })
  @MaxLength(200, { message: "项目名称不能超过 200 个字符" })
  name!: string;

  @IsOptional()
  @IsInt({ message: "录入定义版本号必须是整数" })
  @Min(1, { message: "录入定义版本号必须是正整数" })
  definitionVersion?: number;
}
