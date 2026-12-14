import { ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { resolveEffectiveRoleKeys, type RoleKey } from "@jiangkong/shared-domain";
import {
  assertPaymentExecutionAuthority,
  type PaymentExecutionAuthorityResult
} from "./payment-execution-authority";

export async function assertCurrentProjectFinanceStaff(
  tx: Prisma.TransactionClient,
  actorUserId: string,
  projectId: string,
  directorProxyReason?: string
): Promise<PaymentExecutionAuthorityResult> {
  const actor = await tx.user.findUnique({
    where: { id: actorUserId },
    select: { id: true, isActive: true }
  });
  if (!actor?.isActive) {
    throw new ForbiddenException("当前付款登记账号不存在或已停用");
  }

  const [userPositions, projectMembers] = await Promise.all([
    tx.userPosition.findMany({
      where: { userId: actorUserId, OR: [{ projectId: null }, { projectId }] },
      select: { positionId: true, projectId: true }
    }),
    tx.projectMember.findMany({
      where: { userId: actorUserId, projectId },
      select: { positionKey: true }
    })
  ]);
  const positionIds = [...new Set(userPositions.map((row) => row.positionId))];
  const positions = positionIds.length
    ? await tx.position.findMany({
        where: { id: { in: positionIds } },
        select: { id: true, key: true }
      })
    : [];
  const positionKeyById = new Map(positions.map((row) => [row.id, row.key as RoleKey]));
  const projectPositionKeys = userPositions.flatMap((row) => {
    if (row.projectId === null) return [];
    const key = positionKeyById.get(row.positionId);
    return key ? [key] : [];
  });
  const globalPositionKeys = userPositions.flatMap((row) => {
    if (row.projectId !== null) return [];
    const key = positionKeyById.get(row.positionId);
    return key ? [key] : [];
  });
  const hasProjectFinanceRole =
    projectMembers.some((row) => row.positionKey === "finance_staff") ||
    projectPositionKeys.includes("finance_staff");
  if (hasProjectFinanceRole) {
    return assertPaymentExecutionAuthority(tx, {
      actorUserId,
      accountKind: "company",
      directorProxyReason,
      effectiveRoles: ["finance_staff"]
    });
  }
  const hasFinanceDirectorRole =
    globalPositionKeys.includes("finance_director") ||
    projectMembers.some((row) => row.positionKey === "finance_director") ||
    projectPositionKeys.includes("finance_director");
  if (hasFinanceDirectorRole) {
    return assertPaymentExecutionAuthority(tx, {
      actorUserId,
      accountKind: "company",
      directorProxyReason,
      effectiveRoles: ["finance_director"]
    });
  }
  throw new ForbiddenException("只有当前项目财务人员可以登记实际付款");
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
