import { ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { resolveEffectiveRoleKeys, type RoleKey } from "@jiangkong/shared-domain";
import { activeScopedApprovalDelegatorIds } from "../approval/active-approval-delegations";
import { type InvoiceLedgerDependencies } from "./invoice-ledger-common";
import { type LockedContext } from "./invoice-ledger-context";

const HANDLER_INVOICE_ROLES = new Set<RoleKey>([
  "material_staff",
  "material_director"
]);

type ActorRoleScopes = {
  effectiveRoleKeys: RoleKey[];
  projectRoleKeys: RoleKey[];
};

function assertCurrentHandler(
  context: LockedContext,
  actorUserId: string
) {
  if (
    context.procurement.handlerUserId !== actorUserId ||
    context.version.handlerUserId !== actorUserId
  ) {
    throw new ForbiddenException(
      "只有当前采购经办人可以发起无票或票据异常确认"
    );
  }
}

export async function requireConfirmationSubmitter(
  tx: Prisma.TransactionClient,
  context: LockedContext,
  actorUserId: string
) {
  await requireActiveUser(tx, actorUserId);
  assertCurrentHandler(context, actorUserId);
  const roles = await loadActorRoleScopes(
    tx,
    actorUserId,
    context.procurement.projectId
  );
  if (
    !roles.effectiveRoleKeys.some((role) =>
      HANDLER_INVOICE_ROLES.has(role)
    )
  ) {
    throw new ForbiddenException(
      "当前采购经办人不再具备物资员或物资主管岗位"
    );
  }
}

export async function requireInvoiceManager(
  tx: Prisma.TransactionClient,
  actorUserId: string,
  context: LockedContext
) {
  await requireActiveUser(tx, actorUserId);
  const roles = await loadActorRoleScopes(
    tx,
    actorUserId,
    context.procurement.projectId
  );
  const isCurrentMaterialHandler =
    context.procurement.handlerUserId === actorUserId &&
    context.version.handlerUserId === actorUserId &&
    roles.effectiveRoleKeys.some((role) =>
      HANDLER_INVOICE_ROLES.has(role)
    );
  const isMaterialDirector =
    roles.effectiveRoleKeys.includes("material_director");
  const isProjectFinanceStaff =
    roles.projectRoleKeys.includes("finance_staff");
  const isFinanceDirector =
    roles.effectiveRoleKeys.includes("finance_director");
  if (
    !isCurrentMaterialHandler &&
    !isMaterialDirector &&
    !isProjectFinanceStaff &&
    !isFinanceDirector
  ) {
    throw new ForbiddenException(
      "当前账号无权登记零星采购发票"
    );
  }
}

export async function requireFinanceDirector(
  tx: Prisma.TransactionClient,
  actorUserId: string,
  projectId: string
) {
  await requireActiveUser(tx, actorUserId);
  const roles = await loadActorRoleScopes(
    tx,
    actorUserId,
    projectId
  );
  if (!roles.effectiveRoleKeys.includes("finance_director")) {
    throw new ForbiddenException(
      "只有财务主管可以复核或冲销票据事实"
    );
  }
}

export async function requireClearingFinanceDirector(
  deps: Pick<InvoiceLedgerDependencies, "companyRoles">,
  tx: Prisma.TransactionClient,
  actorUserId: string,
  projectId: string,
  clearingCaseId: string,
  requestedDelegatorUserId: string | null
) {
  if (!requestedDelegatorUserId) {
    await requireFinanceDirector(tx, actorUserId, projectId);
    return null;
  }
  if (requestedDelegatorUserId === actorUserId) {
    throw new ForbiddenException("清算确认委托人不能是当前操作人");
  }
  const caseDelegators = await activeScopedApprovalDelegatorIds(
    tx,
    actorUserId,
    {
      actionKey: "clearing.confirm",
      resourceType: "clearing_case",
      resourceId: clearingCaseId
    }
  );
  const projectDelegators = caseDelegators.includes(requestedDelegatorUserId)
    ? []
    : await activeScopedApprovalDelegatorIds(tx, actorUserId, {
        actionKey: "clearing.confirm",
        resourceType: "clearing_project",
        resourceId: projectId
      });
  if (
    !caseDelegators.includes(requestedDelegatorUserId) &&
    !projectDelegators.includes(requestedDelegatorUserId)
  ) {
    throw new ForbiddenException("清算确认委托不存在、已失效或与当前资源不匹配");
  }
  let delegatedProjectRoles: RoleKey[];
  try {
    delegatedProjectRoles =
      await deps.companyRoles.resolveActiveRoleScopesInTransaction(
        tx,
        requestedDelegatorUserId,
        projectId
      );
  } catch {
    throw new ForbiddenException(
      "只有财务主管可以复核或冲销票据事实"
    );
  }
  if (!delegatedProjectRoles.includes("finance_director")) {
    throw new ForbiddenException(
      "只有财务主管可以复核或冲销票据事实"
    );
  }
  return requestedDelegatorUserId;
}

export async function requireGlobalInvoiceManager(tx: Prisma.TransactionClient, actorUserId: string) {
  const roles = await loadGlobalInvoiceRoles(tx, actorUserId);
  if (!roles.some((role) => role.key === "finance_staff" || role.key === "finance_director")) {
    throw new ForbiddenException("只有全局财务人员可以登记全局发票");
  }
}

export async function requireGlobalFinanceDirector(tx: Prisma.TransactionClient, actorUserId: string) {
  const roles = await loadGlobalInvoiceRoles(tx, actorUserId);
  if (!roles.some((role) => role.key === "finance_director")) {
    throw new ForbiddenException("只有全局财务主管可以作废、开具红字或重开发票");
  }
}

export async function loadGlobalInvoiceRoles(tx: Prisma.TransactionClient, actorUserId: string) {
  await requireActiveUser(tx, actorUserId);
  const positions = await tx.userPosition.findMany({
    where: { userId: actorUserId, projectId: null },
    select: { positionId: true }
  });
  const positionIds = positions.map((position) => position.positionId);
  return positionIds.length
    ? await tx.position.findMany({ where: { id: { in: positionIds } }, select: { key: true } })
    : [];
}

async function requireActiveUser(
  tx: Prisma.TransactionClient,
  actorUserId: string
) {
  const user = await tx.user.findUnique({
    where: { id: actorUserId },
    select: { id: true, isActive: true }
  });
  if (!user?.isActive) {
    throw new ForbiddenException("当前账号不存在或已停用");
  }
}

async function loadActorRoleScopes(
  tx: Prisma.TransactionClient,
  actorUserId: string,
  projectId: string
): Promise<ActorRoleScopes> {
  const [globalPositions, projectPositions, projectMembers] =
    await Promise.all([
      tx.userPosition.findMany({
        where: { userId: actorUserId, projectId: null },
        select: { positionId: true }
      }),
      tx.userPosition.findMany({
        where: { userId: actorUserId, projectId },
        select: { positionId: true }
      }),
      tx.projectMember.findMany({
        where: { userId: actorUserId, projectId },
        select: { positionKey: true }
      })
    ]);
  const positionIds = [
    ...new Set(
      [...globalPositions, ...projectPositions].map(
        (position) => position.positionId
      )
    )
  ];
  const positions = positionIds.length
    ? await tx.position.findMany({
        where: { id: { in: positionIds } },
        select: { id: true, key: true }
      })
    : [];
  const keyByPositionId = new Map(
    positions.map((position) => [
      position.id,
      position.key as RoleKey
    ])
  );
  const globalRoleKeys = globalPositions.flatMap((position) => {
    const role = keyByPositionId.get(position.positionId);
    return role ? [role] : [];
  });
  const projectRoleKeys = [
    ...projectPositions.flatMap((position) => {
      const role = keyByPositionId.get(position.positionId);
      return role ? [role] : [];
    }),
    ...projectMembers.map(
      (member) => member.positionKey as RoleKey
    )
  ];
  return {
    effectiveRoleKeys: resolveEffectiveRoleKeys(
      globalRoleKeys,
      projectRoleKeys
    ),
    projectRoleKeys: [...new Set(projectRoleKeys)]
  };
}
