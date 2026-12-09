import type { RoleKey } from "./roles";

/**
 * 获授权通过 SSO 免登进入「建材进销存」系统的建工智管岗位集合。
 *
 * 与设计规格第 3.1 节及进销存侧 `app/sso.mjs` 角色映射矩阵保持唯一真相：
 * - 管理层：super_admin / chairman / general_manager / deputy_general_manager
 * - 财务部：finance_director / finance_staff
 * - 物资部：material_director / material_staff
 */
export const JXC_INTEGRATION_ALLOWED_ROLE_KEYS = [
  "super_admin",
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "material_director",
  "material_staff"
] as const satisfies readonly RoleKey[];

const JXC_INTEGRATION_ALLOWED_ROLE_SET: ReadonlySet<string> = new Set<string>(
  JXC_INTEGRATION_ALLOWED_ROLE_KEYS
);

/**
 * 判断给定岗位集合是否有权访问「建材进销存」集成入口并签发免登票据。
 */
export function canAccessJxcIntegration(
  roleKeys: readonly RoleKey[] | undefined | null
): boolean {
  if (!Array.isArray(roleKeys) || roleKeys.length === 0) {
    return false;
  }
  return roleKeys.some((role) => JXC_INTEGRATION_ALLOWED_ROLE_SET.has(role));
}
