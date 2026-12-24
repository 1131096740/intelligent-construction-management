import { ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { RoleKey } from "@jiangkong/shared-domain";
import { ProjectVisibilityService } from "../auth/project-visibility.service";

export async function generalProcurementActor(tx: Prisma.TransactionClient, visibility: ProjectVisibilityService, userId: string, projectId: string) {
  const actor = await tx.user.findUnique({ where: { id: userId }, select: { id: true, name: true, isActive: true } });
  if (!actor?.isActive) throw new ForbiddenException("当前账号不存在或已停用");
  const scopes = await visibility.effectiveRoleScopesInTransaction(tx, userId, projectId);
  return { ...actor, ...scopes };
}
export function canReadGeneralProcurement(
  row: { applicantUserId: string; status: string },
  actor: { id: string; globalRoleKeys: RoleKey[]; projectRoleKeys: RoleKey[] }
) {
  if (["draft", "returned"].includes(row.status)) {
    return row.applicantUserId === actor.id;
  }
  return row.applicantUserId === actor.id ||
    actor.globalRoleKeys.some((role) => ["chairman", "general_manager", "deputy_general_manager", "comprehensive_director", "comprehensive_staff", "super_admin"].includes(role)) ||
    actor.projectRoleKeys.some((role) => ["project_manager", "comprehensive_director", "comprehensive_staff"].includes(role)) ||
    (["archived", "closed"].includes(row.status) && (
      actor.globalRoleKeys.includes("general_manager") ||
      actor.globalRoleKeys.includes("deputy_general_manager") ||
      [...actor.globalRoleKeys, ...actor.projectRoleKeys].some((role) => ["finance_staff", "finance_accountant", "finance_director"].includes(role))
    ));
}
