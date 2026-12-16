import { PrismaService } from "../database/prisma.service";
import { approvalRoleLabel, formatApprovalNodeName } from "./pending-handler-display";

export interface LatestApprovalRejection {
  approvalInstanceId: string;
  nodeName: string;
  actorUserId: string;
  actorName: string;
  roleKey: string | null;
  action: "reject" | "return_to_applicant";
  comment: string | null;
  actedAt: string;
  canResubmit: boolean;
}

const REJECTED_INSTANCE_STATUSES = ["rejected", "returned", "returned_to_applicant"] as const;
const REJECTION_LOG_ACTIONS = ["reject", "return_to_applicant"] as const;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export function resolveRejectionNodeName(
  frozenNodes: unknown,
  currentNodeIndex: number,
  approvedRoleKey: string | null
): string {
  const nodes = Array.isArray(frozenNodes) ? frozenNodes : [];
  if (approvedRoleKey) {
    const matched = nodes.find((node) =>
      asStringArray(asRecord(node).roleKeys).includes(approvedRoleKey)
    );
    if (matched) {
      const formatted = formatApprovalNodeName(asRecord(matched));
      if (formatted && formatted !== "审批环节") {
        return formatted;
      }
    }
    return approvalRoleLabel(approvedRoleKey);
  }
  const byIndex = nodes[currentNodeIndex];
  if (byIndex) {
    const formatted = formatApprovalNodeName(asRecord(byIndex));
    if (formatted && formatted !== "审批环节") {
      return formatted;
    }
  }
  return "审批环节";
}

export function resolveActorNameFromRejectionLog(
  log: { actorUserId: string; metadata?: unknown },
  userNames: ReadonlyMap<string, string>
): string {
  const frozen = asRecord(log.metadata).approverName;
  if (typeof frozen === "string" && frozen.trim()) {
    return frozen.trim();
  }
  return userNames.get(log.actorUserId) ?? "审批人";
}

/**
 * 批量读取一组业务单据最新一轮审批的驳回/退回事实。
 * 仅当「最新一轮」审批实例处于 rejected / returned / returned_to_applicant 时才返回，
 * 一旦重新提交开启新一轮（in_progress / approved），自动返回空，避免展示过期驳回提示。
 */
export async function loadLatestApprovalRejections(
  prisma: Pick<PrismaService, "approvalInstance" | "approvalActionLog" | "user">,
  businessType: string,
  businessIds: readonly string[]
): Promise<Map<string, LatestApprovalRejection>> {
  const result = new Map<string, LatestApprovalRejection>();
  const uniqueIds = [...new Set(businessIds.filter((id) => typeof id === "string" && id.length > 0))];
  if (
    !uniqueIds.length ||
    typeof prisma.approvalInstance?.findMany !== "function" ||
    typeof prisma.approvalActionLog?.findMany !== "function"
  ) {
    return result;
  }

  const rounds = await prisma.approvalInstance.findMany({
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
      frozenNodes: true,
      updatedAt: true
    }
  });

  const latestByBusinessId = new Map<string, (typeof rounds)[number]>();
  for (const round of rounds) {
    if (!latestByBusinessId.has(round.businessId)) {
      latestByBusinessId.set(round.businessId, round);
    }
  }

  const rejectedRounds = [...latestByBusinessId.values()].filter((round) =>
    (REJECTED_INSTANCE_STATUSES as readonly string[]).includes(round.status)
  );
  if (!rejectedRounds.length) {
    return result;
  }

  const logs = await prisma.approvalActionLog.findMany({
    where: {
      approvalInstanceId: { in: rejectedRounds.map((round) => round.id) },
      action: { in: [...REJECTION_LOG_ACTIONS] }
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      approvalInstanceId: true,
      actorUserId: true,
      approvedRoleKey: true,
      action: true,
      comment: true,
      metadata: true,
      createdAt: true
    }
  });

  const logByInstanceId = new Map<string, (typeof logs)[number]>();
  for (const log of logs) {
    if (!logByInstanceId.has(log.approvalInstanceId)) {
      logByInstanceId.set(log.approvalInstanceId, log);
    }
  }

  const actorIds = [...new Set([...logByInstanceId.values()].map((log) => log.actorUserId))];
  const users =
    actorIds.length && typeof prisma.user?.findMany === "function"
      ? await prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, name: true }
        })
      : [];
  const userNameById = new Map(users.map((user) => [user.id, user.name]));

  for (const round of rejectedRounds) {
    const log = logByInstanceId.get(round.id);
    if (!log) continue;
    const action = log.action === "return_to_applicant" ? "return_to_applicant" : "reject";
    result.set(round.businessId, {
      approvalInstanceId: round.id,
      nodeName: resolveRejectionNodeName(round.frozenNodes, round.currentNodeIndex, log.approvedRoleKey),
      actorUserId: log.actorUserId,
      actorName: resolveActorNameFromRejectionLog(log, userNameById),
      roleKey: log.approvedRoleKey ?? null,
      action,
      comment: log.comment?.trim() || null,
      actedAt: log.createdAt.toISOString(),
      canResubmit:
        round.status === "returned" ||
        round.status === "returned_to_applicant" ||
        action === "return_to_applicant"
    });
  }

  return result;
}
