import { IsBoolean } from "class-validator";

export class UpdateProjectStatusDto {
  @IsBoolean({ message: "项目启用状态必须是布尔值" })
  isActive!: boolean;
}
