import { ConflictException } from "@nestjs/common";
import type { RoleKey } from "@jiangkong/shared-domain";
import { isParallelApprovalRound } from "../approval/parallel-approval-protocol";

export interface ProjectFinancingQuotaApprovalNode {
  name: string;
  mode: "any";
  roleKeys: RoleKey[];
  approvedRoleKeys?: RoleKey[];
  protocolVersion?: 1;
  executionMode?: "parallel" | "serial";
}

export interface FinancingQuotaApprovalInstanceSnapshot {
  id: string;
  businessId: string;
  applicantUserId: string;
  status: string;
  currentNodeIndex: number;
  frozenNodes: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectFinancingQuotaApprovalSubject {
  id: string;
  requestedByUserId: string;
  approvedByUserId: string | null;
  approvedAt: Date | null;
  status: string;
}

export const PROJECT_FINANCING_QUOTA_APPROVAL_NODES: ProjectFinancingQuotaApprovalNode[] = [
  { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
  { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
];

export const PROJECT_FINANCING_QUOTA_PARALLEL_APPROVAL_NODES: ProjectFinancingQuotaApprovalNode[] =
  PROJECT_FINANCING_QUOTA_APPROVAL_NODES.map((node) => ({
    ...node,
    protocolVersion: 1 as const,
    executionMode: "parallel" as const,
    approvedRoleKeys: [] as RoleKey[]
  }));

export const PROJECT_FINANCING_QUOTA_SERIAL_APPROVAL_NODES: ProjectFinancingQuotaApprovalNode[] =
  PROJECT_FINANCING_QUOTA_APPROVAL_NODES.map((node) => ({
    ...node,
    protocolVersion: 1 as const,
    executionMode: "serial" as const,
    approvedRoleKeys: [] as RoleKey[]
  }));

export function indexProjectFinancingQuotaApprovalInstances(
  instances: FinancingQuotaApprovalInstanceSnapshot[]
) {
  const byBusinessId = new Map<string, FinancingQuotaApprovalInstanceSnapshot>();
  const nonWithdrawnSeen = new Set<string>();
  for (const instance of instances) {
    if (instance.status === "withdrawn") {
      if (!byBusinessId.has(instance.businessId)) {
        byBusinessId.set(instance.businessId, instance);
      }
      continue;
    }
    if (nonWithdrawnSeen.has(instance.businessId)) {
      throw new ConflictException("项目垫资额度存在重复的生命周期审批实例");
    }
    nonWithdrawnSeen.add(instance.businessId);
    byBusinessId.set(instance.businessId, instance);
  }
  return byBusinessId;
}

export function assertProjectFinancingQuotaApprovalLifecycle(
  quota: ProjectFinancingQuotaApprovalSubject,
  instance: FinancingQuotaApprovalInstanceSnapshot | undefined
): {
  instance: FinancingQuotaApprovalInstanceSnapshot;
  nodes: ProjectFinancingQuotaApprovalNode[];
} {
  if (!instance) {
    throw new ConflictException("项目垫资额度缺少生命周期审批实例");
  }
  const shouldHaveApprovalFacts =
    quota.status === "approved" || quota.status === "terminated";
  const hasApprovedBy =
    typeof quota.approvedByUserId === "string" &&
    quota.approvedByUserId.trim().length > 0;
  const hasApprovedAt =
    quota.approvedAt instanceof Date &&
    !Number.isNaN(quota.approvedAt.getTime());
  if (
    hasApprovedBy !== shouldHaveApprovalFacts ||
    hasApprovedAt !== shouldHaveApprovalFacts
  ) {
    throw new ConflictException("项目垫资额度审批终态事实不完整");
  }
  if (quota.status === "draft" || quota.status === "abandoned") {
    if (instance.status !== "withdrawn") {
      throw new ConflictException("项目垫资额度冻结审批链与既定流程不一致");
    }
    return {
      instance,
      nodes: []
    };
  }
  return {
    instance,
    nodes: assertProjectFinancingQuotaApprovalSnapshot(
      instance,
      quota.requestedByUserId,
      quota.status
    )
  };
}

export function assertProjectFinancingQuotaApprovalSnapshot(
  instance: FinancingQuotaApprovalInstanceSnapshot,
  requestedByUserId: string,
  quotaStatus: string
): ProjectFinancingQuotaApprovalNode[] {
  if (instance.applicantUserId !== requestedByUserId) {
    throw new ConflictException("项目垫资额度申请人与审批实例申请人不一致");
  }
  const nodes = readProjectFinancingQuotaApprovalNodes(instance.frozenNodes);
  const expectedRoleKeys: RoleKey[][] = [
    ["finance_director"],
    ["chairman", "general_manager"]
  ];
  const expectedInstanceStatus =
    quotaStatus === "approval_pending"
      ? "in_progress"
      : quotaStatus === "rejected"
        ? "rejected"
        : quotaStatus === "approved" || quotaStatus === "terminated"
          ? "approved"
          : null;
  const terminalApproved = expectedInstanceStatus === "approved";
  const parallel = isParallelApprovalRound(nodes);
  const invalidCommon =
    !expectedInstanceStatus ||
    instance.status !== expectedInstanceStatus ||
    !Number.isInteger(instance.currentNodeIndex) ||
    nodes.length !== expectedRoleKeys.length ||
    nodes.some((node, index) => {
      const approved = node.approvedRoleKeys ?? [];
      const uniqueApproved = new Set(approved);
      return (
        node.name !== PROJECT_FINANCING_QUOTA_APPROVAL_NODES[index]?.name ||
        node.mode !== "any" ||
        !sameOrderedRoleKeys(node.roleKeys, expectedRoleKeys[index] ?? []) ||
        approved.length > 1 ||
        uniqueApproved.size !== approved.length ||
        approved.some((roleKey) => !node.roleKeys.includes(roleKey))
      );
    });
  if (invalidCommon) {
    throw new ConflictException("项目垫资额度冻结审批链与既定流程不一致");
  }

  if (parallel) {
    const pendingIndexes = nodes.flatMap((node, index) =>
      (node.approvedRoleKeys ?? []).length === 0 ? [index] : []
    );
    const invalidParallel = terminalApproved
      ? instance.currentNodeIndex !== expectedRoleKeys.length ||
        pendingIndexes.length !== 0
      : pendingIndexes.length === 0 ||
        instance.currentNodeIndex !== pendingIndexes[0];
    if (invalidParallel) {
      throw new ConflictException("项目垫资额度冻结审批链与既定流程不一致");
    }
    return nodes;
  }

  const invalidSerial =
    (terminalApproved
      ? instance.currentNodeIndex !== expectedRoleKeys.length
      : instance.currentNodeIndex < 0 ||
        instance.currentNodeIndex >= expectedRoleKeys.length) ||
    nodes.some(
      (node, index) =>
        (node.approvedRoleKeys ?? []).length !==
        (terminalApproved || index < instance.currentNodeIndex ? 1 : 0)
    );
  if (invalidSerial) {
    throw new ConflictException("项目垫资额度冻结审批链与既定流程不一致");
  }
  return nodes;
}

function readProjectFinancingQuotaApprovalNodes(
  value: unknown
): ProjectFinancingQuotaApprovalNode[] {
  if (!Array.isArray(value)) return [];
  const nodes: ProjectFinancingQuotaApprovalNode[] = [];
  let sawParallel = false;
  let sawSerialV1 = false;
  let sawLegacy = false;
  for (const rawNode of value) {
    if (!rawNode || typeof rawNode !== "object" || Array.isArray(rawNode)) return [];
    const node = rawNode as Record<string, unknown>;
    const hasProtocolMarker =
      "protocolVersion" in node || "executionMode" in node;
    const isValidParallelNode =
      node.protocolVersion === 1 && node.executionMode === "parallel";
    const isValidSerialV1Node =
      node.protocolVersion === 1 && node.executionMode === "serial";
    if (hasProtocolMarker && !isValidParallelNode && !isValidSerialV1Node) {
      return [];
    }
    if (isValidParallelNode) {
      sawParallel = true;
    } else if (isValidSerialV1Node) {
      sawSerialV1 = true;
    } else {
      sawLegacy = true;
    }
    const modeCount = Number(sawParallel) + Number(sawSerialV1) + Number(sawLegacy);
    if (modeCount > 1) {
      return [];
    }
    if (
      typeof node.name !== "string" ||
      node.name.trim().length === 0 ||
      node.mode !== "any" ||
      !Array.isArray(node.roleKeys) ||
      !node.roleKeys.length ||
      node.roleKeys.some((roleKey) => typeof roleKey !== "string") ||
      (node.approvedRoleKeys !== undefined &&
        (!Array.isArray(node.approvedRoleKeys) ||
          node.approvedRoleKeys.some((roleKey) => typeof roleKey !== "string")))
    ) {
      return [];
    }
    nodes.push({
      name: node.name,
      mode: "any",
      roleKeys: node.roleKeys as RoleKey[],
      approvedRoleKeys: Array.isArray(node.approvedRoleKeys)
        ? node.approvedRoleKeys as RoleKey[]
        : undefined,
      ...(isValidParallelNode
        ? { protocolVersion: 1 as const, executionMode: "parallel" as const }
        : isValidSerialV1Node
          ? { protocolVersion: 1 as const, executionMode: "serial" as const }
          : {})
    });
  }
  return nodes;
}

function sameOrderedRoleKeys(actual: RoleKey[], expected: RoleKey[]) {
  return actual.length === expected.length &&
    actual.every((roleKey, index) => roleKey === expected[index]);
}
