import type { PrismaService } from "../database/prisma.service";
import { APPROVAL_PDF_ROLE_LABELS } from "./approval-pdf-labels";
import { frozenCandidateUserIds, type FrozenApprovalNode } from "./approval-review-identity";
import { activeApprovalNodeIndexes } from "./parallel-approval-protocol";

export interface ActiveApprovalSummary {
  approvalInstanceId: string;
  currentNodeName: string;
  pendingApproverNames: string;
}

const ACTIVE_INSTANCE_STATUSES = ["in_progress", "pending", "approval_pending"] as const;

function asNodeArray(value: unknown): FrozenApprovalNode[] {
  return Array.isArray(value)
    ? value.filter((item): item is FrozenApprovalNode => Boolean(item && typeof item === "object" && !Array.isArray(item)))
    : [];
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
}

function activeCandidateUserIds(node: FrozenApprovalNode): string[] {
  const ids = new Set<string>(frozenCandidateUserIds(node));
  if (Array.isArray(node.assignments)) {
    for (const assignment of node.assignments) {
      if (assignment && typeof assignment === "object" && !Array.isArray(assignment)) {
        const toUserId = (assignment as { toUserId?: unknown }).toUserId;
        if (typeof toUserId === "string" && toUserId.trim()) {
          ids.add(toUserId.trim());
        }
      }
    }
  }
  return [...ids];
}

function pendingRoleLabels(node: FrozenApprovalNode): string[] {
  const approved = new Set(asStringArray(node.approvedRoleKeys));
  return asStringArray(node.roleKeys)
    .filter((role) => !approved.has(role))
    .map((role) => APPROVAL_PDF_ROLE_LABELS[role] ?? role);
}

/**
 * 批量读取一组审批中单据的当前节点与待办审批人摘要。
 * 仅查询最新一轮处于进行中的审批实例，缺失表桩（单测场景）时安全返回空 Map。
 */
export async function loadActiveApprovalSummaries(
  prisma: Pick<PrismaService, "approvalInstance" | "user">,
  businessType: string,
  businessIds: readonly string[]
): Promise<Map<string, ActiveApprovalSummary>> {
  const result = new Map<string, ActiveApprovalSummary>();
  const uniqueIds = [...new Set(businessIds.filter((id) => typeof id === "string" && id.length > 0))];
  if (!uniqueIds.length || typeof prisma.approvalInstance?.findMany !== "function") {
    return result;
  }

  const instances = await prisma.approvalInstance.findMany({
    where: {
      businessType,
      businessId: { in: uniqueIds },
      flowType: { not: "formal_approval_evidence" }
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      businessId: true,
      status: true,
      currentNodeIndex: true,
      frozenNodes: true
    }
  });

  const latestByBusinessId = new Map<string, (typeof instances)[number]>();
  for (const instance of instances) {
    if (!latestByBusinessId.has(instance.businessId)) {
      latestByBusinessId.set(instance.businessId, instance);
    }
  }

  const activeInstances = [...latestByBusinessId.values()].filter((instance) =>
    (ACTIVE_INSTANCE_STATUSES as readonly string[]).includes(instance.status)
  );
  if (!activeInstances.length) return result;

  const parsed = activeInstances.map((instance) => {
    const nodes = asNodeArray(instance.frozenNodes);
    const activeIndexes = activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex)
      .filter((index) => index >= 0 && index < nodes.length);
    const activeNodes = activeIndexes.map((index) => nodes[index]);
    const candidateUserIds = [...new Set(activeNodes.flatMap(activeCandidateUserIds))];
    return { instance, activeNodes, candidateUserIds };
  });

  const allUserIds = [...new Set(parsed.flatMap((entry) => entry.candidateUserIds))];
  const users = allUserIds.length && typeof prisma.user?.findMany === "function"
    ? await prisma.user.findMany({
        where: { id: { in: allUserIds } },
        select: { id: true, name: true }
      })
    : [];
  const userNameById = new Map(users.map((user) => [user.id, user.name]));

  for (const { instance, activeNodes, candidateUserIds } of parsed) {
    const nodeNames = [
      ...new Set(
        activeNodes
          .map((node) => (typeof node.name === "string" ? node.name.trim() : ""))
          .filter(Boolean)
      )
    ];
    const resolvedNames = [
      ...new Set(
        candidateUserIds
          .map((id) => userNameById.get(id)?.trim())
          .filter((name): name is string => Boolean(name))
      )
    ];
    const fallbackRoles = [...new Set(activeNodes.flatMap(pendingRoleLabels))];
    const pendingList = resolvedNames.length ? resolvedNames : fallbackRoles;

    result.set(instance.businessId, {
      approvalInstanceId: instance.id,
      currentNodeName: nodeNames.length ? nodeNames.join("、") : "审批中",
      pendingApproverNames: pendingList.length ? pendingList.join("、") : "待指定审批人"
    });
  }

  return result;
}
