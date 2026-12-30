import { IsIn, IsOptional, IsString, Matches, ValidateIf } from "class-validator";
import { IsMaxUnicodeTextLength } from "../../validation/static-field-validation";
import { REMOVABLE_ROLE_KEYS, type RemovableRoleKey } from "../organization-management-policy";

export class PreviewRoleRemovalDto {
  @IsIn(["remove"], { message: "只支持预览撤销岗位" })
  operation!: "remove";

  @IsString({ message: "人员标识必须是文字" })
  @Matches(/\S/u, { message: "人员标识不能为空白" })
  @IsMaxUnicodeTextLength({ max: 128, message: "人员标识不能超过 128 个字符" })
  userId!: string;

  @IsIn(["global", "project"], { message: "岗位范围不正确" })
  scope!: "global" | "project";

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString({ message: "项目标识必须是文字" })
  @Matches(/\S/u, { message: "项目标识不能为空白" })
  @IsMaxUnicodeTextLength({ max: 128, message: "项目标识不能超过 128 个字符" })
  projectId?: string | null;

  @IsIn(REMOVABLE_ROLE_KEYS, { message: "岗位键不正确" })
  roleKey!: RemovableRoleKey;
}
