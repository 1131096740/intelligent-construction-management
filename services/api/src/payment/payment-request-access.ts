import { ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { resolveEffectiveRoleKeys, type RoleKey } from "@jiangkong/shared-domain";

export async function assertCurrentProjectFinanceStaff(
  tx: Prisma.TransactionClient,
  actorUserId: string,
  projectId: string
): Promise<void> {
  const actor = await tx.user.findUnique({
    where: { id: actorUserId },
    select: { id: true, isActive: true }
  });
  if (!actor?.isActive) {
    throw new ForbiddenException("当前付款登记账号不存在或已停用");
  }

  const [projectPositions, projectMembers] = await Promise.all([
    tx.userPosition.findMany({
      where: { userId: actorUserId, projectId },
      select: { positionId: true }
    }),
    tx.projectMember.findMany({
      where: { userId: actorUserId, projectId },
      select: { positionKey: true }
    })
  ]);
  const positionIds = [...new Set(projectPositions.map((row) => row.positionId))];
  const positions = positionIds.length
    ? await tx.position.findMany({
        where: { id: { in: positionIds } },
        select: { id: true, key: true }
      })
    : [];
  const hasProjectFinanceRole =
    projectMembers.some((row) => row.positionKey === "finance_staff") ||
    positions.some((row) => row.key === "finance_staff");
  if (!hasProjectFinanceRole) {
    throw new ForbiddenException("只有当前项目财务人员可以登记实际付款");
  }
}

export async function loadActorRoleKeys(
  tx: Parameters<typeof loadActorRoleScopes>[0],
  actorUserId: string,
  projectId: string
): Promise<RoleKey[]> {
  const roles = await loadActorRoleScopes(tx, actorUserId, projectId);
  return resolveEffectiveRoleKeys(roles.globalRoleKeys, roles.projectRoleKeys);
}

export async function loadActorRoleScopes(
  tx: {
    userPosition: {
      findMany(input: unknown): Promise<Array<{ positionId: string; projectId: string | null }>>;
    };
    projectMember: { findMany(input: unknown): Promise<Array<{ positionKey: string }>> };
    position: { findMany(input: unknown): Promise<Array<{ id: string; key: string }>> };
  },
  actorUserId: string,
  projectId: string
) {
  const [globalPositions, projectPositions, projectMembers] = await Promise.all([
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null } }),
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId } }),
    tx.projectMember.findMany({ where: { userId: actorUserId, projectId } })
  ]);
  const positionIds = Array.from(
    new Set([...globalPositions, ...projectPositions].map((position) => position.positionId))
  );
  const positions = positionIds.length
    ? await tx.position.findMany({ where: { id: { in: positionIds } } })
    : [];
  const keys = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
  return {
    globalRoleKeys: globalPositions.flatMap((position) => keys.get(position.positionId) ?? []),
    projectRoleKeys: [
      ...projectPositions.flatMap((position) => keys.get(position.positionId) ?? []),
      ...projectMembers.map((member) => member.positionKey as RoleKey)
    ]
  };
}
