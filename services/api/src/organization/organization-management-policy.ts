import {
  DUAL_SCOPE_ROLE_KEYS,
  GLOBAL_USER_POSITION_ROLE_KEYS,
  isRetiredRoleKey,
  ORGANIZATION_DIRECTORY_READ_ROLE_KEYS,
  RETIRED_ROLE_KEYS,
  ROLE_KEYS,
  type RetiredRoleKey,
  type RoleKey
} from "@jiangkong/shared-domain";
import { BadRequestException } from "@nestjs/common";
import { ORDINARY_EMPLOYEE_ROLES } from "./employee-management-policy";

export const RETIRED_ROLE_ADDITION_ERROR = "该岗位已停用移除，不能新增配置";

export type RemovableRoleKey = RoleKey | RetiredRoleKey;

export const REMOVABLE_ROLE_KEYS: readonly RemovableRoleKey[] = [
  ...ROLE_KEYS,
  ...RETIRED_ROLE_KEYS
];

/** 组织目录与人员管理的岗位集合由 shared-domain 单点定义，导航矩阵同源引用。 */
export const ORGANIZATION_MANAGER_ROLE_KEYS: readonly RoleKey[] =
  ORGANIZATION_DIRECTORY_READ_ROLE_KEYS;

export function roleScope(roleKey: RoleKey): "global" | "project" {
  return GLOBAL_USER_POSITION_ROLE_KEYS.includes(roleKey) ? "global" : "project";
}

export function resolveRoleAssignmentScope(
  roleKey: RoleKey,
  input: { scope?: "global" | "project"; projectId?: string | null } = {}
): "global" | "project" {
  if (isRetiredRoleKey(roleKey)) {
    throw new BadRequestException(RETIRED_ROLE_ADDITION_ERROR);
  }
  const projectId = input.projectId?.trim();
  if (input.projectId !== undefined && input.projectId !== null && !projectId) {
    throw new BadRequestException("请选择有效项目");
  }
  const scope = input.scope ?? (projectId ? "project" : roleScope(roleKey));
  if (scope === "global") {
    if (projectId) throw new BadRequestException("公司岗位不能同时选择项目");
    if (!GLOBAL_USER_POSITION_ROLE_KEYS.includes(roleKey)) {
      throw new BadRequestException("请为该岗位选择具体项目");
    }
  } else {
    if (!projectId) throw new BadRequestException("项目岗位必须选择项目");
    if (GLOBAL_USER_POSITION_ROLE_KEYS.includes(roleKey) && !DUAL_SCOPE_ROLE_KEYS.includes(roleKey)) {
      throw new BadRequestException("该岗位只能安排在公司范围");
    }
  }
  return scope;
}

export function canManageRole(actorRoles: readonly RoleKey[], roleKey: RemovableRoleKey) {
  if (roleKey === "super_admin") return actorRoles.includes("super_admin");
  if (actorRoles.includes("chairman")) return true;
  if (isRetiredRoleKey(roleKey)) return actorRoles.includes("comprehensive_director");
  return actorRoles.includes("comprehensive_director") && ORDINARY_EMPLOYEE_ROLES.includes(roleKey);
}

export function requiresDepartmentBoundary(actorRoles: readonly RoleKey[]) {
  return !actorRoles.some((role) =>
    role === "super_admin" || role === "chairman" || role === "general_manager" || role === "deputy_general_manager" || role === "comprehensive_director"
  );
}
