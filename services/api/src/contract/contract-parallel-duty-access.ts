import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { resolveEffectiveRoleKeys, type RoleKey } from "@jiangkong/shared-domain";
import { activeApprovalNodeIndexes, isApprovalDutyComplete, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { task12NativeApprovalAssignments, task12NativeSealAssignments } from "../file/task12-native-review-readiness";
import { loadProjectApprovalAssignments } from "../approval/project-approval-assignments";
import { activeScopedApprovalDelegatorIds } from "../approval/active-approval-delegations";
import {
  isFrozenDelegateAssignmentLive,
  isGovernedFrozenApprovalNode,
  loadFrozenDelegateAssignmentVerification,
  resolveApprovalReviewIdentity,
  type ApprovalActorRoleScopes,
  type FrozenApprovalAssignment,
  type FrozenApprovalNode
} from "../approval/approval-review-identity";
import { sensitiveBusinessReadAllowedBatch } from "../auth/sensitive-business-read";
import { isLegacyContractParallelRound } from "./contract-approval-cutover";

export const MATERIAL_CONTRACT_TYPE_KEYS: ReadonlySet<string> = new Set([
  "material_purchase",
  "equipment_rental"
]);

export const ENGINEERING_CONTRACT_TYPE_KEYS: ReadonlySet<string> = new Set([
  "labor_subcontract",
  "professional_subcontract"
]);

/**
 * 轨 1 最小授权（非草稿态）：
 * - 物资部主管（全局）：仅限材料采购/机械租赁合同；
 * - 项目技术总工（该项目内）：仅限所属项目的劳务分包/专业分包合同；
 * - 始终排除 super_admin。
 */
export function hasScopedContractApprovalFileRole(
  contractTypeKey: string | null | undefined,
  roleScopes: { globalRoleKeys: readonly RoleKey[]; projectRoleKeys: readonly RoleKey[] } | undefined
): boolean {
  if (!roleScopes) return false;
  if (
    roleScopes.globalRoleKeys.includes("super_admin") ||
    roleScopes.projectRoleKeys.includes("super_admin")
  ) {
    return false;
  }
  const normalizedType = contractTypeKey?.trim() ?? "";
  if (
    MATERIAL_CONTRACT_TYPE_KEYS.has(normalizedType) &&
    roleScopes.globalRoleKeys.includes("material_director")
  ) {
    return true;
  }
  if (
    ENGINEERING_CONTRACT_TYPE_KEYS.has(normalizedType) &&
    roleScopes.projectRoleKeys.includes("engineering_director")
  ) {
    return true;
  }
  return false;
}

export const CONTRACT_PARALLEL_DUTY_RESOURCE = "contract_approval_duty";
export const contractParallelDutyId = (instanceId: string, nodeIndex: number) => `${instanceId}:${nodeIndex}`;

export async function hasActiveContractGlobalRole(tx: Prisma.TransactionClient, userId: string, role: RoleKey): Promise<boolean> {
  const roles = [role, "super_admin"];
  const native = role === "comprehensive_director" ? await task12NativeSealAssignments(tx, userId) : undefined;
  const rows = native?.global ?? await tx.$queryRaw<Array<{ userId: string; roleKey: string }>>(Prisma.sql`
    SELECT up."userId", p."key" AS "roleKey"
    FROM "UserPosition" up INNER JOIN "Position" p ON p."id" = up."positionId"
    INNER JOIN "User" u ON u."id" = up."userId"
    WHERE up."projectId" IS NULL AND up."userId" = ${userId} AND u."isActive" = TRUE
      AND p."key" IN (${Prisma.join(roles)})
    FOR SHARE OF up, p, u
  `);
  return rows.some(row => row.userId === userId && row.roleKey === role) && !rows.some(row => row.roleKey === "super_admin");
}

/** One immutable owner per round; never reconstruct history from current Version. */
export function contractRoundSubmissionSnapshot(nodes: unknown): Record<string, unknown> | null {
  if ((!isParallelApprovalRound(nodes) && !isSerialApprovalRound(nodes)) || nodes.slice(1).some(node => "submissionSnapshot" in node)) return null;
  const snapshot = nodes[0].submissionSnapshot;
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  const value = snapshot as Record<string, unknown>;
  return value.submissionProtocolVersion === 2 && typeof value.contractVersionId === "string" && typeof value.documentContentFingerprint === "string" && /^[a-f0-9]{64}$/u.test(value.documentContentFingerprint) && Number.isInteger(value.documentContentRevision) ? value : null;
}

export function contractPendingApprovalSnapshot(
  version: {
    id: string; status: string; numericProtocolVersion: number;
    draftRevision: number; documentContentRevision: number;
    documentContentFingerprint: string | null;
  } | null,
  round: {
    businessType: string; businessId: string; flowType: string; status: string;
    applicantUserId: string; frozenNodes: unknown;
  } | null
) {
  if (version?.numericProtocolVersion !== 2 || version.status !== "in_approval" ||
      round?.businessType !== "contract_version" || round.businessId !== version.id ||
      round.flowType !== "contract.approve" || round.status !== "in_progress") return null;
  const snapshot = contractRoundSubmissionSnapshot(round.frozenNodes);
  return snapshot && snapshot.contractVersionId === version.id &&
    snapshot.applicantUserId === round.applicantUserId &&
    snapshot.draftRevision === version.draftRevision &&
    snapshot.documentContentRevision === version.documentContentRevision &&
    snapshot.documentContentFingerprint === version.documentContentFingerprint
    ? snapshot : null;
}

export function contractParallelApprovalEpoch(
  version: Parameters<typeof contractPendingApprovalSnapshot>[0],
  round: (NonNullable<Parameters<typeof contractPendingApprovalSnapshot>[1]> & { id: string }) | null
): string | undefined {
  const snapshot = contractPendingApprovalSnapshot(version, round);
  if (!version || !round || !snapshot) return undefined;
  return createHash("sha256").update(JSON.stringify([
    "contract.approve/v2", version.id, round.id, round.applicantUserId,
    version.draftRevision, version.documentContentRevision, version.documentContentFingerprint
  ])).digest("hex");
}

const CONTRACT_APPROVAL_FORM_READER_ROLES = new Set<RoleKey>([
  "contract_staff", "contract_director", "project_manager", "finance_staff", "finance_accountant",
  "finance_director", "comprehensive_director", "comprehensive_staff", "deputy_general_manager", "chairman", "general_manager"
]);

export function contractApprovalFormHasReaderRole(roles: readonly RoleKey[]) {
  return roles.some(role => CONTRACT_APPROVAL_FORM_READER_ROLES.has(role));
}

function frozenContractDutyRoleScope(node: Record<string, unknown>, role: RoleKey) {
  const scopes = node.roleScopesByRole;
  if (!scopes || typeof scopes !== "object" || Array.isArray(scopes)) return null;
  const scope = (scopes as Record<string, unknown>)[role];
  return scope === "global" || scope === "project" ? scope : null;
}

export function pendingContractApprovalFormHasReaderRole(nodes: unknown, scopes?: ApprovalActorRoleScopes, actorUserId?: string) {
  if (!scopes || (!isParallelApprovalRound(nodes) && !isSerialApprovalRound(nodes))) return false;
  if (isLegacyContractParallelRound(nodes)) {
    if (!actorUserId || scopes.globalRoleKeys.includes("super_admin")) return false;
    const actorRoleKeys = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
    return nodes.some(node => {
      if (node.skipped === true) return false;
      const identity = resolveApprovalReviewIdentity({ node: { ...node, approvedRoleKeys: [] }, actorUserId,
        actorRoleKeys, actorRoleScopes: scopes, legacyContractRoute: true });
      return identity?.representedUserId === actorUserId && !identity.viaAssignment;
    });
  }
  const activeNodes = nodes.filter(node => node.skipped !== true);
  const dutyRoles = new Set(activeNodes.flatMap(node => node.roleKeys as RoleKey[]));
  const independentRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys)
    .filter(role => !dutyRoles.has(role));
  if (contractApprovalFormHasReaderRole(independentRoles)) return true;

  if (scopes.globalRoleKeys.includes("super_admin")) return false;
  return activeNodes.some(node => (node.roleKeys as RoleKey[]).some(role => {
    const scope = frozenContractDutyRoleScope(node, role);
    if (scope === "global") return scopes.globalRoleKeys.includes(role);
    return scope === "project" && scopes.projectRoleKeys.includes(role);
  }));
}

async function loadUserRoleScopesForContractAccess(
  client: unknown,
  userId: string,
  projectId: string
): Promise<ApprovalActorRoleScopes> {
  const db = client as {
    userPosition?: { findMany?: (args: Record<string, unknown>) => Promise<Array<{ positionId: string; projectId: string | null }>> };
    position?: { findMany?: (args: Record<string, unknown>) => Promise<Array<{ id: string; key: string }>> };
    projectMember?: { findMany?: (args: Record<string, unknown>) => Promise<Array<{ positionKey: string }>> };
  };
  if (typeof db.userPosition?.findMany !== "function" || typeof db.position?.findMany !== "function") {
    return { globalRoleKeys: [], projectRoleKeys: [] };
  }
  const [userPositions, projectMembers] = await Promise.all([
    db.userPosition.findMany({
      where: { userId, OR: [{ projectId: null }, { projectId }] },
      select: { positionId: true, projectId: true }
    }),
    typeof db.projectMember?.findMany === "function"
      ? db.projectMember.findMany({
          where: { userId, projectId },
          select: { positionKey: true }
        })
      : Promise.resolve([])
  ]);
  const posIds = [...new Set(userPositions.map((row) => row.positionId))];
  const positions = posIds.length
    ? await db.position.findMany({
        where: { id: { in: posIds } },
        select: { id: true, key: true }
      })
    : [];
  const keyById = new Map(positions.map((pos) => [pos.id, pos.key as RoleKey]));
  const globalRoleKeys = [
    ...new Set(
      userPositions
        .filter((row) => row.projectId === null)
        .map((row) => keyById.get(row.positionId))
        .filter((role): role is RoleKey => Boolean(role))
    )
  ];
  const projectRoleKeys = [
    ...new Set([
      ...userPositions
        .filter((row) => row.projectId === projectId)
        .map((row) => keyById.get(row.positionId))
        .filter((role): role is RoleKey => Boolean(role)),
      ...projectMembers.map((row) => row.positionKey as RoleKey)
    ])
  ];
  return { globalRoleKeys, projectRoleKeys };
}

/**
 * 轨 2（动态在途委托/转审）：判断活跃非 super_admin 账号是否为该合同在途审批轮中
 * 任一当前/后续未完成未跳过节点的有效被委托人或转审受让人（支持跨项目被委托人）。
 */
export async function hasActiveContractVersionDelegation(
  client: unknown,
  instance: {
    id: string;
    businessId?: string;
    status: string;
    currentNodeIndex?: number | null;
    frozenNodes?: unknown;
  } | null | undefined,
  projectId: string,
  actorUserId: string
): Promise<boolean> {
  if (!instance || !["in_progress", "approval_pending"].includes(instance.status)) return false;
  if (!Array.isArray(instance.frozenNodes) || !instance.frozenNodes.length) return false;
  const db = client as {
    user?: { findUnique?: (args: Record<string, unknown>) => Promise<{ isActive: boolean } | null> };
    approvalDelegation?: {
      findMany?: (args: Record<string, unknown>) => Promise<Array<{
        fromUserId: string;
        toUserId?: string;
        enabled?: boolean;
        startsAt?: Date;
        endsAt?: Date;
        actionKey?: string | null;
        resourceType?: string | null;
        resourceId?: string | null;
      }>>;
    };
  };
  if (typeof db.user?.findUnique === "function") {
    const actor = await db.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
    if (actor && actor.isActive === false) return false;
  }
  const actorScopes = await loadUserRoleScopesForContractAccess(client, actorUserId, projectId);
  if (
    actorScopes.globalRoleKeys.includes("super_admin") ||
    actorScopes.projectRoleKeys.includes("super_admin")
  ) {
    return false;
  }

  const nodes = instance.frozenNodes as FrozenApprovalNode[];
  const isParallel = isParallelApprovalRound(nodes);
  const isSerial = isSerialApprovalRound(nodes);
  const isLegacyCutover = isLegacyContractParallelRound(nodes);
  const isV2Round = (isParallel || isSerial) && !isLegacyCutover && contractRoundSubmissionSnapshot(nodes) !== null;
  const startIndex = isParallel
    ? 0
    : Math.max(0, typeof instance.currentNodeIndex === "number" ? instance.currentNodeIndex : 0);
  const now = new Date();

  if (isV2Round) {
    if (typeof db.approvalDelegation?.findMany !== "function") return false;
    const allowedResourceIds = nodes
      .map((node, idx) =>
        idx >= startIndex &&
        node.skipped !== true &&
        !isApprovalDutyComplete(node as unknown as Record<string, unknown>)
          ? contractParallelDutyId(instance.id, idx)
          : null
      )
      .filter((id): id is string => Boolean(id));
    if (!allowedResourceIds.length) return false;
    const rawDelegations = await db.approvalDelegation.findMany({
      where: {
        toUserId: actorUserId,
        enabled: true,
        startsAt: { lte: now },
        endsAt: { gt: now },
        actionKey: "contract.approve",
        resourceType: CONTRACT_PARALLEL_DUTY_RESOURCE,
        resourceId: { in: allowedResourceIds }
      },
      select: {
        fromUserId: true,
        toUserId: true,
        enabled: true,
        startsAt: true,
        endsAt: true,
        actionKey: true,
        resourceType: true,
        resourceId: true
      }
    });
    const prefix = `${instance.id}:`;
    for (const delegation of rawDelegations) {
      if (delegation.enabled === false) continue;
      if (delegation.toUserId && delegation.toUserId !== actorUserId) continue;
      if (delegation.startsAt instanceof Date && delegation.startsAt.getTime() > now.getTime()) continue;
      if (delegation.endsAt instanceof Date && delegation.endsAt.getTime() <= now.getTime()) continue;
      if (
        delegation.actionKey !== "contract.approve" ||
        delegation.resourceType !== CONTRACT_PARALLEL_DUTY_RESOURCE ||
        typeof delegation.resourceId !== "string" ||
        !delegation.resourceId.startsWith(prefix)
      ) {
        continue;
      }
      const nodeIndex = Number(delegation.resourceId.slice(prefix.length));
      if (!Number.isInteger(nodeIndex) || nodeIndex < startIndex || nodeIndex >= nodes.length) continue;
      const node = nodes[nodeIndex] as unknown as Record<string, unknown>;
      if (!node || node.skipped === true || isApprovalDutyComplete(node)) continue;
      if (typeof db.user?.findUnique === "function") {
        const principal = await db.user.findUnique({ where: { id: delegation.fromUserId }, select: { isActive: true } });
        if (principal && principal.isActive === false) continue;
      }
      const principalScopes = await loadUserRoleScopesForContractAccess(client, delegation.fromUserId, projectId);
      if (
        principalScopes.globalRoleKeys.includes("super_admin") ||
        principalScopes.projectRoleKeys.includes("super_admin")
      ) {
        continue;
      }
      const approved = Array.isArray(node.approvedRoleKeys) ? node.approvedRoleKeys : [];
      const pendingRoles = (Array.isArray(node.roleKeys) ? (node.roleKeys as RoleKey[]) : []).filter(
        (role) => !approved.includes(role)
      );
      const matchesDuty = pendingRoles.some((role) => {
        const scope = frozenContractDutyRoleScope(node, role);
        if (scope === "global") return principalScopes.globalRoleKeys.includes(role);
        if (scope === "project") return principalScopes.projectRoleKeys.includes(role);
        return false;
      });
      if (matchesDuty) return true;
    }
    return false;
  }

  // Legacy V1 round: check live transfer/delegate assignments and active standing global delegations
  const verification = await loadFrozenDelegateAssignmentVerification(client, nodes, {
    resourceType: "contract_version",
    resourceId: instance.businessId
  });
  const standingDelegations =
    !isLegacyCutover && typeof db.approvalDelegation?.findMany === "function"
      ? await db.approvalDelegation.findMany({
          where: {
            toUserId: actorUserId,
            enabled: true,
            startsAt: { lte: now },
            endsAt: { gt: now },
            actionKey: null,
            resourceType: null,
            resourceId: null
          },
          select: { fromUserId: true, enabled: true, startsAt: true, endsAt: true, actionKey: true, resourceType: true, resourceId: true }
        })
      : [];
  const activeDelegators: Array<{ userId: string; roleKeys: RoleKey[]; roleScopes: ApprovalActorRoleScopes }> = [];
  for (const delegation of standingDelegations) {
    if (delegation.enabled === false) continue;
    if (delegation.startsAt instanceof Date && delegation.startsAt.getTime() > now.getTime()) continue;
    if (delegation.endsAt instanceof Date && delegation.endsAt.getTime() <= now.getTime()) continue;
    if (delegation.actionKey != null || delegation.resourceType != null || delegation.resourceId != null) continue;
    if (typeof db.user?.findUnique === "function") {
      const principal = await db.user.findUnique({ where: { id: delegation.fromUserId }, select: { isActive: true } });
      if (principal && principal.isActive === false) continue;
    }
    const scopes = await loadUserRoleScopesForContractAccess(client, delegation.fromUserId, projectId);
    if (scopes.globalRoleKeys.includes("super_admin") || scopes.projectRoleKeys.includes("super_admin")) continue;
    activeDelegators.push({
      userId: delegation.fromUserId,
      roleKeys: resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys),
      roleScopes: scopes
    });
  }
  const actorRoleKeys = resolveEffectiveRoleKeys(actorScopes.globalRoleKeys, actorScopes.projectRoleKeys);
  for (let idx = startIndex; idx < nodes.length; idx += 1) {
    const node = nodes[idx];
    if (!node || node.skipped === true) continue;
    if (isApprovalDutyComplete(node as unknown as Record<string, unknown>)) continue;
    const assignments = Array.isArray(node.assignments)
      ? (node.assignments as FrozenApprovalAssignment[])
      : [];
    const hasLiveAssignment = assignments.some(
      (assignment) =>
        assignment.toUserId === actorUserId &&
        isFrozenDelegateAssignmentLive(assignment, now, verification)
    );
    if (hasLiveAssignment) {
      const identity = resolveApprovalReviewIdentity({
        node,
        actorUserId,
        actorRoleKeys,
        actorRoleScopes: actorScopes,
        activeDelegators,
        legacyContractRoute: true,
        now,
        delegateAssignmentVerification: verification
      });
      if (identity?.viaAssignment) return true;
    }
    if (activeDelegators.length > 0 && isGovernedFrozenApprovalNode(node)) {
      const identity = resolveApprovalReviewIdentity({
        node,
        actorUserId,
        actorRoleKeys,
        actorRoleScopes: actorScopes,
        activeDelegators,
        legacyContractRoute: true,
        now,
        delegateAssignmentVerification: verification
      });
      if (identity && identity.representedUserId !== actorUserId) return true;
    }
  }
  return false;
}

/**
 * 轨 2（关联合同生效版本联动）：若操作人对本合同下任一非草稿付款申请具备敏感读取/审批/委托权，
 * 放行只读该合同已生效版本的正式文件与归档件（始终排除 super_admin 与停用用户）。
 */
export async function hasEffectiveContractPaymentReadAccess(
  client: unknown,
  contractId: string,
  actorUserId: string,
  actorRoleKeys: readonly RoleKey[]
): Promise<boolean> {
  if (actorRoleKeys.includes("super_admin")) return false;
  const db = client as {
    $queryRaw?: Prisma.TransactionClient["$queryRaw"];
    user?: { findUnique?: (args: Record<string, unknown>) => Promise<{ isActive: boolean } | null> };
    paymentRequest?: {
      findMany?: (args: Record<string, unknown>) => Promise<
        Array<{ id: string; status?: string; paymentPlanId?: string | null }>
      >;
    };
    paymentPlan?: {
      findMany?: (args: Record<string, unknown>) => Promise<
        Array<{ id: string; createdByUserId?: string | null; submittedByUserId?: string | null }>
      >;
    };
  };
  if (typeof db.paymentRequest?.findMany !== "function" || typeof db.$queryRaw !== "function") {
    return false;
  }
  if (typeof db.user?.findUnique === "function") {
    const actor = await db.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
    if (actor && actor.isActive === false) return false;
  }
  const payments = await db.paymentRequest.findMany({
    where: { contractId, status: { not: "draft" } },
    select: { id: true, status: true, paymentPlanId: true },
    take: 50
  });
  const nonDraftPayments = (Array.isArray(payments) ? payments : []).filter(
    (payment) => payment && typeof payment.id === "string" && payment.status !== "draft"
  );
  if (!nonDraftPayments.length) return false;
  const allowed = await sensitiveBusinessReadAllowedBatch(
    db as Pick<Prisma.TransactionClient, "$queryRaw">,
    "payment_request",
    actorUserId,
    nonDraftPayments.map((payment) => ({
      businessId: payment.id,
      roleKeys: actorRoleKeys
    }))
  );
  if (allowed.size > 0) return true;

  const paymentPlanIds = [
    ...new Set(
      nonDraftPayments
        .map((payment) => payment.paymentPlanId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  ];
  if (!paymentPlanIds.length) return false;
  const planRows = typeof db.paymentPlan?.findMany === "function"
    ? await db.paymentPlan.findMany({
        where: { id: { in: paymentPlanIds } },
        select: { id: true, createdByUserId: true, submittedByUserId: true }
      })
    : [];
  const planById = new Map(
    (Array.isArray(planRows) ? planRows : []).map((plan) => [plan.id, plan])
  );
  const allowedPlans = await sensitiveBusinessReadAllowedBatch(
    db as Pick<Prisma.TransactionClient, "$queryRaw">,
    "project_fund_plan",
    actorUserId,
    paymentPlanIds.map((planId) => {
      const plan = planById.get(planId);
      const preparedByUserId =
        plan &&
        (plan.createdByUserId === actorUserId || plan.submittedByUserId === actorUserId)
          ? actorUserId
          : null;
      return {
        businessId: planId,
        roleKeys: actorRoleKeys,
        preparedByUserId
      };
    })
  );
  return allowedPlans.size > 0;
}

/** Frozen duties define scope; current active assignments define who may discharge them. */
export async function contractParallelDutyIdentity(tx: Prisma.TransactionClient, round: {
  id: string; status: string; currentNodeIndex: number; frozenNodes: unknown;
}, projectId: string, actorUserId: string, nodeIndex: number, lockAssignments = true) {
  if (round.status !== "in_progress" || (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes)) || !activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex).includes(nodeIndex)) return null;
  const node = round.frozenNodes[nodeIndex];
  if (node?.skipped === true) return null;
  const approved = Array.isArray(node.approvedRoleKeys) ? node.approvedRoleKeys : [];
  const pending = (node.roleKeys as RoleKey[]).filter(role => !approved.includes(role));
  if (pending.some(role => !frozenContractDutyRoleScope(node, role))) return null;
  const [actor] = await tx.$queryRaw<Array<{ id: string; isActive: boolean }>>(Prisma.sql`SELECT "id", "isActive" FROM "User" WHERE "id" = ${actorUserId}${lockAssignments ? Prisma.sql` FOR SHARE` : Prisma.empty}`);
  if (!actor?.isActive) return null;
  const currentRole = async (userId: string) => {
    const projectRoles = pending.filter(role => frozenContractDutyRoleScope(node, role) === "project");
    const globalRoles = [...pending.filter(role => frozenContractDutyRoleScope(node, role) === "global"), "super_admin"];
    const native = lockAssignments ? await task12NativeApprovalAssignments(tx, "review", projectId, userId, projectRoles, globalRoles) : undefined;
    const projectAssignments = native?.project ?? (projectRoles.length ? await loadProjectApprovalAssignments(tx, projectId, projectRoles, userId, lockAssignments) : []);
    const globalAssignments = native?.global ?? (globalRoles.length ? await tx.$queryRaw<Array<{ userId: string; roleKey: string }>>(Prisma.sql`
      SELECT up."userId", p."key" AS "roleKey"
      FROM "UserPosition" up INNER JOIN "Position" p ON p."id" = up."positionId"
      INNER JOIN "User" u ON u."id" = up."userId"
      WHERE up."projectId" IS NULL AND up."userId" = ${userId} AND u."isActive" = TRUE
        AND p."key" IN (${Prisma.join(globalRoles)})
      ${lockAssignments ? Prisma.sql`FOR SHARE OF up, p, u` : Prisma.empty}
    `) : []);
    if (globalAssignments.some(row => row.roleKey === "super_admin")) return "super_admin" as RoleKey;
    return pending.find(role => [...projectAssignments, ...globalAssignments].some(row => row.userId === userId && row.roleKey === role));
  };
  const directRole = await currentRole(actorUserId);
  if (directRole === "super_admin") return null;
  if (directRole) return { approvedRoleKey: directRole, representedUserId: actorUserId, viaAssignment: false, delegationId: null };
  const scope = { actionKey: "contract.approve", resourceType: CONTRACT_PARALLEL_DUTY_RESOURCE, resourceId: contractParallelDutyId(round.id, nodeIndex) };
  const now = new Date();
  for (const fromUserId of await activeScopedApprovalDelegatorIds(tx, actorUserId, scope, now)) {
    const delegator = await tx.user.findUnique({ where: { id: fromUserId } });
    if (!delegator?.isActive) continue;
    const role = await currentRole(fromUserId);
    const mandate = await tx.approvalDelegation.findFirst({ where: { ...scope, fromUserId, toUserId: actorUserId, enabled: true, startsAt: { lte: now }, endsAt: { gt: now } } });
    if (role && role !== "super_admin" && mandate) {
      if (lockAssignments) await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalDelegation" WHERE "id" = ${mandate.id} FOR SHARE`);
      const verifiedNow = new Date();
      const current = await tx.approvalDelegation.findFirst({ where: { id: mandate.id, ...scope, fromUserId, toUserId: actorUserId, enabled: true, startsAt: { lte: verifiedNow }, endsAt: { gt: verifiedNow } } });
      if (current) return { approvedRoleKey: role, representedUserId: fromUserId, viaAssignment: false, delegationId: mandate.id };
    }
  }
  return null;
}
