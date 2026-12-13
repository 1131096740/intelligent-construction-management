import { IsString, MaxLength } from "class-validator";

export class UpdateProjectDto {
  @IsString({ message: "项目名称必须是文字" })
  @MaxLength(200, { message: "项目名称不能超过 200 个字符" })
  name!: string;
}
