import type { PrismaService } from "../database/prisma.service";
import {
  resolvePendingHandlersForInstances,
  type MyApprovalTurnState,
  type PendingHandlerMode
} from "./pending-handler-display";

export interface ActiveApprovalSummary {
  approvalInstanceId: string;
  currentNodeName: string;
  pendingApproverNames: string;
  currentHandlerNames: string[];
  currentHandlerMode: PendingHandlerMode;
  currentHandlerSubtitle: string;
  myApprovalTurnState?: MyApprovalTurnState;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
}

const ACTIVE_INSTANCE_STATUSES = ["in_progress", "pending", "approval_pending"] as const;

export interface LoadActiveApprovalSummaryOptions {
  projectIdByBusinessId?: ReadonlyMap<string, string | null | undefined>;
  prioritizeUserId?: string;
}

/**
 * 批量读取一组审批中单据的当前节点与待办审批人摘要。
 * 仅查询最新一轮处于进行中的审批实例，缺失表桩（单测场景）时安全返回空 Map。
 */
export async function loadActiveApprovalSummaries(
  prisma: Partial<Pick<PrismaService, "approvalInstance" | "user" | "position" | "userPosition" | "projectMember">>,
  businessType: string,
  businessIds: readonly string[],
  options?: LoadActiveApprovalSummaryOptions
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
      applicantUserId: true,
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

  const resolvedByInstanceId = await resolvePendingHandlersForInstances(
    prisma,
    activeInstances.map((instance) => ({
      id: instance.id,
      businessId: instance.businessId,
      businessType,
      projectId: options?.projectIdByBusinessId?.get(instance.businessId) ?? null,
      applicantUserId: instance.applicantUserId ?? null,
      status: instance.status,
      currentNodeIndex: instance.currentNodeIndex,
      frozenNodes: instance.frozenNodes
    })),
    { prioritizeUserId: options?.prioritizeUserId }
  );

  for (const instance of activeInstances) {
    const summary = resolvedByInstanceId.get(instance.id);
    if (summary) {
      result.set(instance.businessId, summary);
    }
  }

  return result;
}
