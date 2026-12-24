import { ForbiddenException } from "@nestjs/common";
import { Prisma, type GeneralProcurement } from "@prisma/client";
import type { RoleKey } from "@jiangkong/shared-domain";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { activeScopedApprovalDelegatorIds } from "../approval/active-approval-delegations";

export const GENERAL_REQUEST_DUTY_RESOURCE = "general_procurement_approval_duty";
export const generalRequestDutyId = (roundId: string, index: number) => `${roundId}:${index}`;
export async function generalRequestActor(tx: Prisma.TransactionClient, visibility: ProjectVisibilityService, userId: string, projectId: string | null) {
  const actor = await tx.user.findUnique({ where: { id: userId }, select: { id: true, name: true, isActive: true } });
  if (!actor?.isActive) throw new ForbiddenException("当前账号不存在或已停用");
  let scopes: { globalRoleKeys: RoleKey[]; projectRoleKeys: RoleKey[] };
  if (projectId) {
    scopes = await visibility.effectiveRoleScopesInTransaction(tx, userId, projectId);
  } else {
    const assignments = await tx.userPosition.findMany({ where: { userId, projectId: null }, select: { positionId: true } });
    const positions = assignments.length
      ? await tx.position.findMany({ where: { id: { in: assignments.map(row => row.positionId) } }, select: { key: true } })
      : [];
    scopes = { globalRoleKeys: positions.map(row => row.key as RoleKey), projectRoleKeys: [] as RoleKey[] };
  }
  const isSuperAdmin =
    scopes.globalRoleKeys.includes("super_admin") ||
    scopes.projectRoleKeys.includes("super_admin");
  return {
    ...actor,
    globalRoleKeys: isSuperAdmin ? (["super_admin"] as RoleKey[]) : scopes.globalRoleKeys,
    projectRoleKeys: isSuperAdmin ? ([] as RoleKey[]) : scopes.projectRoleKeys
  };
}
export function generalRequestCanRead(row: Pick<GeneralProcurement, "applicantUserId"> & { status?: string }, actor: Awaited<ReturnType<typeof generalRequestActor>>) {
  if (row.status && ["draft", "returned"].includes(row.status)) {
    return row.applicantUserId === actor.id;
  }
  return row.applicantUserId === actor.id ||
    actor.globalRoleKeys.some(role => [
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "comprehensive_director",
      "comprehensive_staff",
      "finance_director",
      "finance_staff",
      "finance_accountant",
      "super_admin"
    ].includes(role)) ||
    actor.projectRoleKeys.some(role => [
      "project_manager",
      "comprehensive_director",
      "comprehensive_staff",
      "finance_director",
      "finance_staff",
      "finance_accountant"
    ].includes(role));
}
async function lockCurrentAuthority(tx: Prisma.TransactionClient, userId: string, projectId: string | null) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR SHARE`);
  await tx.$queryRaw(Prisma.sql`SELECT up."userId" FROM "UserPosition" up INNER JOIN "Position" p ON p."id" = up."positionId"
    WHERE up."userId" = ${userId} AND (up."projectId" IS NULL ${projectId ? Prisma.sql`OR up."projectId" = ${projectId}` : Prisma.empty}) FOR SHARE OF up, p`);
  if (projectId) await tx.$queryRaw(Prisma.sql`SELECT "userId" FROM "ProjectMember" WHERE "userId" = ${userId} AND "projectId" = ${projectId} FOR SHARE`);
}
export async function generalRequestDutyIdentity(tx: Prisma.TransactionClient, visibility: ProjectVisibilityService,
  row: Pick<GeneralProcurement, "projectId" | "scope">, round: { id: string; frozenNodes: unknown; currentNodeIndex: number }, index: number, actorUserId: string, delegated = true, lock = false) {
  if ((!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes)) || !activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex).includes(index)) return null;
  const node = (round.frozenNodes as Array<Record<string, unknown>>)[index];
  const roles = node.roleKeys as RoleKey[];
  const currentActor = async (userId: string) => {
    if (lock) await lockCurrentAuthority(tx, userId, row.projectId);
    try { return await generalRequestActor(tx, visibility, userId, row.projectId); }
    catch (error) { if (error instanceof ForbiddenException) return undefined; throw error; }
  };
  const isSuperAdminActor = (candidate: Awaited<ReturnType<typeof generalRequestActor>>) =>
    candidate.globalRoleKeys.includes("super_admin") || candidate.projectRoleKeys.includes("super_admin");
  const directRole = (candidate: Awaited<ReturnType<typeof generalRequestActor>>) =>
    isSuperAdminActor(candidate)
      ? undefined
      : roles.find(role => role === "project_manager" ? Boolean(row.projectId && candidate.projectRoleKeys.includes(role))
          : role === "comprehensive_director" && (candidate.globalRoleKeys.includes(role) || Boolean(row.projectId && candidate.projectRoleKeys.includes(role))));
  const actor = await currentActor(actorUserId);
  if (!actor || isSuperAdminActor(actor)) return null;
  const role = directRole(actor);
  if (role) return { approvedRoleKey: role, representedUserId: actorUserId, delegationId: null };
  if (!delegated) return null;
  const ids = await activeScopedApprovalDelegatorIds(tx, actorUserId, { actionKey: "general_procurement.approve", resourceType: GENERAL_REQUEST_DUTY_RESOURCE, resourceId: generalRequestDutyId(round.id, index) });
  for (const id of ids) {
    const represented = await currentActor(id);
    const originalRole = represented && directRole(represented);
    if (originalRole) {
      const mandate = await tx.approvalDelegation.findFirst({ where: { fromUserId: id, toUserId: actorUserId, enabled: true,
        actionKey: "general_procurement.approve", resourceType: GENERAL_REQUEST_DUTY_RESOURCE, resourceId: generalRequestDutyId(round.id, index), startsAt: { lte: new Date() }, endsAt: { gt: new Date() } }, select: { id: true } });
      if (mandate && lock) {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalDelegation" WHERE "id" = ${mandate.id} FOR SHARE`);
        const current = await tx.approvalDelegation.findUnique({ where: { id: mandate.id } });
        if (!current?.enabled || current.startsAt > new Date() || current.endsAt <= new Date() || current.toUserId !== actorUserId || current.fromUserId !== id) continue;
      }
      if (mandate) return { approvedRoleKey: originalRole, representedUserId: id, delegationId: mandate.id };
    }
  }
  return null;
}
