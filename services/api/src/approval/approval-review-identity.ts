import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { RoleKey } from "@jiangkong/shared-domain";

export interface FrozenApprovalAssignment {
  kind?: "transfer" | "delegate";
  fromUserId?: unknown;
  fromRoleKey?: unknown;
  toUserId?: unknown;
  delegationId?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  ordinaryPaymentDelegation?: unknown;
}

export interface FrozenDelegateAssignmentRecord {
  id: string;
  fromUserId: string;
  toUserId: string;
  enabled: boolean;
  startsAt: Date;
  endsAt: Date;
  actionKey?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
}

export interface FrozenDelegateAssignmentVerification {
  records: readonly FrozenDelegateAssignmentRecord[];
  resourceType?: string;
  resourceId?: string;
  verified: boolean;
}

export interface FrozenApprovalNode {
  protocolVersion?: unknown;
  executionMode?: unknown;
  name?: unknown;
  mode?: unknown;
  roleKeys?: unknown;
  approvedRoleKeys?: unknown;
  candidateUserIds?: unknown;
  candidateUserIdsByRole?: unknown;
  roleScopesByRole?: unknown;
  selectedUserId?: unknown;
  assignments?: unknown;
  skipped?: unknown;
  skipReason?: unknown;
}

export interface ApprovalReviewIdentity {
  approvedRoleKey: RoleKey;
  representedUserId: string;
  viaAssignment: boolean;
}

export interface ActiveApprovalDelegatorIdentity {
  userId: string;
  roleKeys: readonly RoleKey[];
  roleScopes?: ApprovalActorRoleScopes;
}

export interface ApprovalActorRoleScopes {
  globalRoleKeys: readonly RoleKey[];
  projectRoleKeys: readonly RoleKey[];
}

export function isGovernedFrozenApprovalNode(node: unknown): node is FrozenApprovalNode {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  return ["candidateUserIdsByRole", "candidateUserIds", "selectedUserId"].some((key) =>
    Object.prototype.hasOwnProperty.call(node, key)
  );
}

function parseAssignmentIsoTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeRecordDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }
  return null;
}

export function isFrozenDelegateAssignmentLive(
  assignment: FrozenApprovalAssignment,
  now: Date = new Date(),
  verification?: FrozenDelegateAssignmentVerification
): boolean {
  if (assignment.kind !== "delegate") return true;
  const nowMs = now.getTime();
  let startsAtMs: number | null = null;
  let endsAtMs: number | null = null;

  if (assignment.startsAt !== undefined) {
    startsAtMs = parseAssignmentIsoTimestamp(assignment.startsAt);
    if (startsAtMs === null || nowMs < startsAtMs) return false;
  }
  if (assignment.endsAt !== undefined) {
    endsAtMs = parseAssignmentIsoTimestamp(assignment.endsAt);
    if (endsAtMs === null || nowMs >= endsAtMs) return false;
  }
  if (startsAtMs !== null && endsAtMs !== null && startsAtMs >= endsAtMs) {
    return false;
  }

  // Ordinary parallel payment delegations do not write ApprovalDelegation rows;
  // their time window is enforced above and principal role liveness in ordinary-payment-parallel.ts.
  if (assignment.ordinaryPaymentDelegation === true) {
    return true;
  }

  const hasDelegationId =
    assignment.delegationId !== undefined && assignment.delegationId !== null;
  if (hasDelegationId) {
    if (
      typeof assignment.delegationId !== "string" ||
      !assignment.delegationId.trim()
    ) {
      return false;
    }
    if (!verification?.verified) {
      return true;
    }
    const record = verification.records.find(
      (item) => item.id === assignment.delegationId
    );
    if (!record || record.enabled !== true) return false;
    if (
      typeof assignment.fromUserId === "string" &&
      record.fromUserId !== assignment.fromUserId
    ) {
      return false;
    }
    if (
      typeof assignment.toUserId === "string" &&
      record.toUserId !== assignment.toUserId
    ) {
      return false;
    }
    if (record.startsAt.getTime() > nowMs || record.endsAt.getTime() <= nowMs) {
      return false;
    }
    if (
      verification.resourceType &&
      record.resourceType &&
      (record.resourceType !== verification.resourceType ||
        (verification.resourceId && record.resourceId !== verification.resourceId))
    ) {
      return false;
    }
    return true;
  }

  // Legacy delegate snapshot without delegationId:
  // If matching ApprovalDelegation rows exist in DB, at least one must still be active;
  // if none exist (ancient pre-table snapshot or minimal unit-test stub), keep backward compatibility.
  if (!verification?.verified) {
    return true;
  }
  if (
    typeof assignment.fromUserId !== "string" ||
    typeof assignment.toUserId !== "string"
  ) {
    return false;
  }
  const matching = verification.records.filter((record) => {
    if (
      record.fromUserId !== assignment.fromUserId ||
      record.toUserId !== assignment.toUserId
    ) {
      return false;
    }
    if (!verification.resourceType) return true;
    const isGlobal =
      (record.actionKey === null || record.actionKey === undefined) &&
      (record.resourceType === null || record.resourceType === undefined) &&
      (record.resourceId === null || record.resourceId === undefined);
    if (isGlobal) return true;
    return (
      record.resourceType === verification.resourceType &&
      (!verification.resourceId || record.resourceId === verification.resourceId)
    );
  });
  if (!matching.length) {
    return true;
  }
  return matching.some(
    (record) =>
      record.enabled === true &&
      record.startsAt.getTime() <= nowMs &&
      record.endsAt.getTime() > nowMs
  );
}

export async function loadFrozenDelegateAssignmentVerification(
  client: unknown,
  nodesOrNode: unknown,
  scope?: { resourceType?: string; resourceId?: string }
): Promise<FrozenDelegateAssignmentVerification> {
  const nodes: FrozenApprovalNode[] = Array.isArray(nodesOrNode)
    ? nodesOrNode.filter(
        (item): item is FrozenApprovalNode =>
          Boolean(item && typeof item === "object" && !Array.isArray(item))
      )
    : nodesOrNode && typeof nodesOrNode === "object" && !Array.isArray(nodesOrNode)
      ? [nodesOrNode as FrozenApprovalNode]
      : [];

  const delegationIds = new Set<string>();
  const legacyPairMap = new Map<string, { fromUserId: string; toUserId: string }>();
  for (const node of nodes) {
    if (!Array.isArray(node.assignments)) continue;
    for (const raw of node.assignments) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const assignment = raw as FrozenApprovalAssignment;
      if (assignment.kind !== "delegate" || assignment.ordinaryPaymentDelegation === true) {
        continue;
      }
      if (typeof assignment.delegationId === "string" && assignment.delegationId.trim()) {
        delegationIds.add(assignment.delegationId.trim());
      } else if (
        typeof assignment.fromUserId === "string" &&
        assignment.fromUserId &&
        typeof assignment.toUserId === "string" &&
        assignment.toUserId
      ) {
        legacyPairMap.set(`${assignment.fromUserId}\u0000${assignment.toUserId}`, {
          fromUserId: assignment.fromUserId,
          toUserId: assignment.toUserId
        });
      }
    }
  }

  if (delegationIds.size === 0 && legacyPairMap.size === 0) {
    return { records: [], ...scope, verified: true };
  }

  const delegationClient = (
    client as {
      approvalDelegation?: {
        findMany?: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
      };
    } | null | undefined
  )?.approvalDelegation;
  if (typeof delegationClient?.findMany !== "function") {
    return { records: [], ...scope, verified: false };
  }

  const orClauses: Array<Record<string, unknown>> = [];
  if (delegationIds.size > 0) {
    orClauses.push({ id: { in: [...delegationIds] } });
  }
  for (const pair of legacyPairMap.values()) {
    if (scope?.resourceType && scope?.resourceId) {
      orClauses.push({
        fromUserId: pair.fromUserId,
        toUserId: pair.toUserId,
        resourceType: scope.resourceType,
        resourceId: scope.resourceId
      });
      orClauses.push({
        fromUserId: pair.fromUserId,
        toUserId: pair.toUserId,
        actionKey: null,
        resourceType: null,
        resourceId: null
      });
    } else {
      orClauses.push({
        fromUserId: pair.fromUserId,
        toUserId: pair.toUserId
      });
    }
  }

  const rawRows = await delegationClient.findMany({
    where: { OR: orClauses },
    select: {
      id: true,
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

  const records: FrozenDelegateAssignmentRecord[] = [];
  for (const row of Array.isArray(rawRows) ? rawRows : []) {
    if (!row || typeof row !== "object") continue;
    const startsAt = normalizeRecordDate(row.startsAt);
    const endsAt = normalizeRecordDate(row.endsAt);
    if (
      typeof row.id !== "string" ||
      typeof row.fromUserId !== "string" ||
      typeof row.toUserId !== "string" ||
      typeof row.enabled !== "boolean" ||
      !startsAt ||
      !endsAt
    ) {
      continue;
    }
    records.push({
      id: row.id,
      fromUserId: row.fromUserId,
      toUserId: row.toUserId,
      enabled: row.enabled,
      startsAt,
      endsAt,
      actionKey: typeof row.actionKey === "string" ? row.actionKey : null,
      resourceType: typeof row.resourceType === "string" ? row.resourceType : null,
      resourceId: typeof row.resourceId === "string" ? row.resourceId : null
    });
  }

  return { records, ...scope, verified: true };
}

export function resolveApprovalReviewIdentity(input: {
  node: FrozenApprovalNode;
  actorUserId: string;
  actorRoleKeys: readonly RoleKey[];
  actorRoleScopes?: ApprovalActorRoleScopes;
  activeDelegators?: readonly ActiveApprovalDelegatorIdentity[];
  legacyContractRoute?: boolean;
  now?: Date;
  delegateAssignmentVerification?: FrozenDelegateAssignmentVerification;
}): ApprovalReviewIdentity | null {
  if (input.node.skipped === true) return null;
  const pendingRoles = pendingRoleKeys(input.node);
  if (!pendingRoles.length) return null;
  if (
    input.actorRoleKeys.includes("super_admin") ||
    Boolean(input.actorRoleScopes?.globalRoleKeys.includes("super_admin"))
  ) {
    return null;
  }

  const directRole = directFrozenRole(
    input.node,
    input.actorUserId,
    pendingRoles,
    input.actorRoleKeys,
    input.actorRoleScopes,
    input.legacyContractRoute
  );
  if (directRole) {
    return { approvedRoleKey: directRole, representedUserId: input.actorUserId, viaAssignment: false };
  }

  const now = input.now ?? new Date();
  const assignments = Array.isArray(input.node.assignments)
    ? (input.node.assignments as FrozenApprovalAssignment[])
    : [];
  for (const assignment of assignments) {
    if (assignment.toUserId !== input.actorUserId) continue;
    if (typeof assignment.fromRoleKey !== "string") continue;
    const role = assignment.fromRoleKey as RoleKey;
    if (!pendingRoles.includes(role)) continue;
    if (
      !isFrozenDelegateAssignmentLive(
        assignment,
        now,
        input.delegateAssignmentVerification
      )
    ) {
      continue;
    }
    if (isGovernedFrozenApprovalNode(input.node)) {
      if (
        typeof assignment.fromUserId !== "string" ||
        !isFrozenCandidateForRole(input.node, assignment.fromUserId, role)
      ) {
        continue;
      }
      return { approvedRoleKey: role, representedUserId: assignment.fromUserId, viaAssignment: true };
    }
    return {
      approvedRoleKey: role,
      representedUserId:
        typeof assignment.fromUserId === "string" ? assignment.fromUserId : input.actorUserId,
      viaAssignment: true
    };
  }

  for (const delegator of input.activeDelegators ?? []) {
    const delegatorUserId = delegator.userId;
    const delegatedRole = isGovernedFrozenApprovalNode(input.node)
      ? uniqueFrozenRole(input.node, delegatorUserId, Object.prototype.hasOwnProperty.call(input.node, "candidateUserIdsByRole") ? pendingRoles.filter(role => hasRoleAtFrozenScope(input.node, role, delegator.roleKeys, delegator.roleScopes, input.legacyContractRoute)) : pendingRoles)
      : pendingRoles.find((role) => delegator.roleKeys.includes(role));
    if (delegatedRole && hasRoleAtFrozenScope(
      input.node,
      delegatedRole,
      delegator.roleKeys,
      delegator.roleScopes,
      input.legacyContractRoute
    )) {
      return { approvedRoleKey: delegatedRole, representedUserId: delegatorUserId, viaAssignment: false };
    }
  }

  if (isGovernedFrozenApprovalNode(input.node)) return null;
  const legacyRole = pendingRoles.find((role) => input.actorRoleKeys.includes(role));
  return legacyRole
    ? { approvedRoleKey: legacyRole, representedUserId: input.actorUserId, viaAssignment: false }
    : null;
}

export function frozenCandidateUserIds(node: FrozenApprovalNode): string[] {
  if (!isGovernedFrozenApprovalNode(node)) return [];
  const selected = typeof node.selectedUserId === "string" ? [node.selectedUserId] : [];
  const union = stringArray(node.candidateUserIds);
  const byRole = candidateMap(node.candidateUserIdsByRole);
  return Array.from(new Set([...selected, ...union, ...Object.values(byRole).flat()]));
}

export async function isSuperAdminUser(tx: unknown, userId: string): Promise<boolean> {
  const client = tx as {
    userPosition?: {
      findMany?: (input: unknown) => Promise<Array<{ positionId?: unknown }>>;
    };
    position?: {
      findMany?: (input: unknown) => Promise<Array<{ id?: unknown; key?: unknown }>>;
    };
  };
  if (
    typeof client.userPosition?.findMany !== "function" ||
    typeof client.position?.findMany !== "function"
  ) {
    return false;
  }
  const assignments = await client.userPosition.findMany({
    where: { userId, projectId: null },
    select: { positionId: true }
  });
  const positionIds = Array.from(
    new Set(
      (assignments ?? [])
        .map((row) => row?.positionId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  );
  if (!positionIds.length) return false;
  const positions = await client.position.findMany({
    where: { id: { in: positionIds } },
    select: { id: true, key: true }
  });
  return (positions ?? []).some((position) => position?.key === "super_admin");
}

export async function assertActiveApprovalRecipient(
  tx: unknown,
  userId: string
): Promise<void> {
  const userClient = (tx as { user?: { findUnique(input: unknown): Promise<{ isActive: boolean } | null> } }).user;
  if (userClient) {
    const recipient = await userClient.findUnique({ where: { id: userId }, select: { isActive: true } });
    if (!recipient?.isActive) {
      throw new BadRequestException("审批接收人不存在或已停用，请重新选择");
    }
  }
  if (await isSuperAdminUser(tx, userId)) {
    throw new ForbiddenException("技术管理员不能作为业务审批接收人，请重新选择");
  }
}

function directFrozenRole(
  node: FrozenApprovalNode,
  userId: string,
  pendingRoles: RoleKey[],
  actorRoleKeys: readonly RoleKey[],
  actorRoleScopes?: ApprovalActorRoleScopes,
  legacyContractRoute = false
): RoleKey | null {
  if (!isGovernedFrozenApprovalNode(node)) return null;
  if (Object.prototype.hasOwnProperty.call(node, "selectedUserId") && node.selectedUserId !== userId) {
    return null;
  }
  const role = uniqueFrozenRole(node, userId, Object.prototype.hasOwnProperty.call(node, "candidateUserIdsByRole") ? pendingRoles.filter(candidate => hasRoleAtFrozenScope(node, candidate, actorRoleKeys, actorRoleScopes, legacyContractRoute)) : pendingRoles);
  return role && hasRoleAtFrozenScope(
    node,
    role,
    actorRoleKeys,
    actorRoleScopes,
    legacyContractRoute
  ) ? role : null;
}

function uniqueFrozenRole(
  node: FrozenApprovalNode,
  userId: string,
  pendingRoles: RoleKey[]
): RoleKey | null {
  // Standing delegation must represent the selected person, just like direct review and explicit assignment.
  if (Object.prototype.hasOwnProperty.call(node, "selectedUserId") && node.selectedUserId !== userId) return null;
  const mapPresent = Object.prototype.hasOwnProperty.call(node, "candidateUserIdsByRole");
  if (mapPresent) {
    const byRole = candidateMap(node.candidateUserIdsByRole);
    const matches = pendingRoles.filter((role) => byRole[role]?.includes(userId));
    // An OR ("any") node is satisfied by one actual held role even when one person
    // holds several of its duties (e.g. finance_staff + finance_director). The frozen
    // role order is the deterministic signing-role priority; all-sign nodes stay closed.
    const orNode = node.mode === "any" && stringArray(node.roleKeys).length > 1;
    return matches.length === 1 || (orNode && matches.length > 0) ? matches[0] : null;
  }
  const unionPresent = Object.prototype.hasOwnProperty.call(node, "candidateUserIds");
  if (unionPresent && stringArray(node.candidateUserIds).includes(userId) && pendingRoles.length === 1) {
    return pendingRoles[0];
  }
  if (typeof node.selectedUserId === "string" && node.selectedUserId === userId && pendingRoles.length === 1) {
    return pendingRoles[0];
  }
  return null;
}

function isFrozenCandidateForRole(
  node: FrozenApprovalNode,
  userId: string,
  role: RoleKey
) {
  if (
    Object.prototype.hasOwnProperty.call(node, "selectedUserId") &&
    node.selectedUserId !== userId
  ) {
    return false;
  }
  if (Object.prototype.hasOwnProperty.call(node, "candidateUserIdsByRole")) {
    return candidateMap(node.candidateUserIdsByRole)[role]?.includes(userId) === true;
  }
  return stringArray(node.candidateUserIds).includes(userId);
}

function pendingRoleKeys(node: FrozenApprovalNode): RoleKey[] {
  const approved = new Set(stringArray(node.approvedRoleKeys));
  return stringArray(node.roleKeys)
    .filter((role) => !approved.has(role))
    .map((role) => role as RoleKey);
}

function candidateMap(value: unknown): Partial<Record<RoleKey, string[]>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).map(([key, ids]) => [key, stringArray(ids)])
  ) as Partial<Record<RoleKey, string[]>>;
}

function hasRoleAtFrozenScope(
  node: FrozenApprovalNode,
  role: RoleKey,
  actorRoleKeys: readonly RoleKey[],
  actorRoleScopes?: ApprovalActorRoleScopes,
  legacyContractRoute = false
) {
  const explicitScopes = roleScopeMap(node.roleScopesByRole);
  const scope = explicitScopes[role] ?? (
    legacyContractRoute && !Object.keys(explicitScopes).length
      ? legacyContractFrozenRoleScope(node, role)
      : undefined
  );
  if (legacyContractRoute && !scope && !Object.keys(explicitScopes).length) return false;
  if (!scope || !actorRoleScopes) return actorRoleKeys.includes(role);
  return (scope === "global"
    ? actorRoleScopes.globalRoleKeys
    : actorRoleScopes.projectRoleKeys
  ).includes(role);
}

const LEGACY_CONTRACT_FROZEN_NODE_SCOPES: ReadonlyArray<{
  name: string;
  roleScopes: Partial<Record<RoleKey, "global" | "project">>;
}> = [
  { name: "合同部主管", roleScopes: { contract_director: "global" } },
  { name: "物资主管", roleScopes: { material_director: "global" } },
  { name: "所属项目总工", roleScopes: { engineering_director: "project" } },
  { name: "所属技术总工", roleScopes: { engineering_director: "project" } },
  { name: "项目技术总工", roleScopes: { engineering_director: "project" } },
  { name: "所属项目技术总工", roleScopes: { engineering_director: "project" } },
  { name: "项目经理", roleScopes: { project_manager: "project" } },
  { name: "综合部主管", roleScopes: { comprehensive_director: "global" } },
  { name: "财务主管", roleScopes: { finance_director: "global" } },
  { name: "副总经理", roleScopes: { deputy_general_manager: "global" } },
  { name: "董事长/总经理", roleScopes: { chairman: "global", general_manager: "global" } }
];

function legacyContractFrozenRoleScope(
  node: FrozenApprovalNode,
  role: RoleKey
): "global" | "project" | undefined {
  if (typeof node.name !== "string") return undefined;
  const definition = LEGACY_CONTRACT_FROZEN_NODE_SCOPES.find(
    (candidate) => candidate.name === node.name
  );
  if (!definition) return undefined;
  const expectedRoleKeys = Object.keys(definition.roleScopes);
  const nodeRoleKeys = stringArray(node.roleKeys);
  if (
    nodeRoleKeys.length !== expectedRoleKeys.length ||
    !nodeRoleKeys.every((roleKey) => expectedRoleKeys.includes(roleKey))
  ) {
    return undefined;
  }
  return definition.roleScopes[role];
}

function roleScopeMap(value: unknown): Partial<Record<RoleKey, "global" | "project">> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, "global" | "project"] =>
      entry[1] === "global" || entry[1] === "project"
    )
  ) as Partial<Record<RoleKey, "global" | "project">>;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
