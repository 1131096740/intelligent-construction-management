import { ConflictException } from "@nestjs/common";
import { isParallelApprovalRound } from "./parallel-approval-protocol";

export const APPROVAL_WITHDRAWAL_BLOCKED_AFTER_APPROVAL_MESSAGE =
  "已有审批人同意，当前不可自行撤回，请联系后续审批人退回";

export interface ApprovalWithdrawalInstanceLike {
  id: string;
  currentNodeIndex?: number | null;
  frozenNodes?: unknown;
}

export interface ApprovalActionLogLike {
  approvalInstanceId?: string;
  action?: string | null;
}

export interface ApprovalWithdrawalPrismaClient {
  approvalActionLog?: {
    findFirst?: (args: {
      where: {
        approvalInstanceId: string;
        action: string;
      };
      select: { id: true; action?: true };
    }) => Promise<{ id: string; action?: string | null } | null>;
    findMany?: (args: {
      where: {
        approvalInstanceId: string | { in: string[] };
        action: string;
      };
      select: { approvalInstanceId: true; action?: true };
    }) => Promise<Array<{ approvalInstanceId?: string; action?: string | null }>>;
  };
}

export function hasApprovedFrozenApprovalNode(frozenNodes: unknown): boolean {
  if (!Array.isArray(frozenNodes)) return false;
  return frozenNodes.some((node) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return false;
    const approvedRoleKeys = (node as { approvedRoleKeys?: unknown }).approvedRoleKeys;
    return Array.isArray(approvedRoleKeys) && approvedRoleKeys.length > 0;
  });
}

export function hasInstanceLevelApprovalProgress(
  instance: ApprovalWithdrawalInstanceLike | null | undefined
): boolean {
  if (!instance) return false;
  if (hasApprovedFrozenApprovalNode(instance.frozenNodes)) return true;
  if (
    !isParallelApprovalRound(instance.frozenNodes) &&
    typeof instance.currentNodeIndex === "number" &&
    Number.isInteger(instance.currentNodeIndex) &&
    instance.currentNodeIndex > 0
  ) {
    return true;
  }
  return false;
}

export function hasApproveActionLog(
  logs: readonly ApprovalActionLogLike[] | null | undefined,
  approvalInstanceId?: string
): boolean {
  if (!Array.isArray(logs) || logs.length === 0) return false;
  return logs.some(
    (log) =>
      log.action === "approve" &&
      (approvalInstanceId === undefined ||
        log.approvalInstanceId === undefined ||
        log.approvalInstanceId === approvalInstanceId)
  );
}

/**
 * 读侧判定（同步）：当调用方已加载本轮审批动作日志时直接复用，避免重复查库。
 * 只要本轮存在任意已同意节点、串联已推进或 action = 'approve' 日志，即禁止撤回。
 */
export function canWithdrawBeforeFirstApprovalFromLoaded(
  instance: ApprovalWithdrawalInstanceLike | null | undefined,
  logs?: readonly ApprovalActionLogLike[] | null
): boolean {
  if (!instance) return false;
  if (hasInstanceLevelApprovalProgress(instance)) return false;
  if (hasApproveActionLog(logs, instance.id)) return false;
  return true;
}

/**
 * 读侧判定（异步）：本轮 ApprovalInstance 尚未有任何审批人点同意时返回 true，否则返回 false。
 */
export async function canWithdrawApprovalInstanceBeforeFirstApproval(
  client: ApprovalWithdrawalPrismaClient | null | undefined,
  instance: ApprovalWithdrawalInstanceLike | null | undefined
): Promise<boolean> {
  if (!instance) return false;
  if (hasInstanceLevelApprovalProgress(instance)) return false;

  if (typeof client?.approvalActionLog?.findFirst === "function") {
    const existing = await client.approvalActionLog.findFirst({
      where: {
        approvalInstanceId: instance.id,
        action: "approve"
      },
      select: { id: true, action: true }
    });
    if (existing && (existing.action === undefined || existing.action === "approve")) {
      return false;
    }
  } else if (typeof client?.approvalActionLog?.findMany === "function") {
    const existing = await client.approvalActionLog.findMany({
      where: {
        approvalInstanceId: instance.id,
        action: "approve"
      },
      select: { approvalInstanceId: true, action: true }
    });
    if (
      existing.some(
        (log) =>
          (log.action === undefined || log.action === "approve") &&
          (log.approvalInstanceId === undefined || log.approvalInstanceId === instance.id)
      )
    ) {
      return false;
    }
  }

  return true;
}

/**
 * 批量读侧辅助：返回一组审批实例中「已有任意审批人同意」的 instanceId 集合，供列表接口批量过滤。
 */
export async function findApprovalInstanceIdsWithApprovals(
  client: ApprovalWithdrawalPrismaClient | null | undefined,
  instances: readonly (ApprovalWithdrawalInstanceLike | null | undefined)[]
): Promise<Set<string>> {
  const approvedIds = new Set<string>();
  const pendingCheckIds: string[] = [];

  for (const instance of instances) {
    if (!instance) continue;
    if (hasInstanceLevelApprovalProgress(instance)) {
      approvedIds.add(instance.id);
    } else {
      pendingCheckIds.push(instance.id);
    }
  }

  if (pendingCheckIds.length === 0) return approvedIds;

  const uniqueIds = [...new Set(pendingCheckIds)];
  const uniqueIdSet = new Set(uniqueIds);

  if (typeof client?.approvalActionLog?.findMany === "function") {
    const logs = await client.approvalActionLog.findMany({
      where: {
        approvalInstanceId: { in: uniqueIds },
        action: "approve"
      },
      select: { approvalInstanceId: true, action: true }
    });
    for (const log of logs) {
      if (
        (log.action === undefined || log.action === "approve") &&
        typeof log.approvalInstanceId === "string" &&
        uniqueIdSet.has(log.approvalInstanceId)
      ) {
        approvedIds.add(log.approvalInstanceId);
      }
    }
  } else if (typeof client?.approvalActionLog?.findFirst === "function") {
    for (const id of uniqueIds) {
      const existing = await client.approvalActionLog.findFirst({
        where: {
          approvalInstanceId: id,
          action: "approve"
        },
        select: { id: true, action: true }
      });
      if (existing && (existing.action === undefined || existing.action === "approve")) {
        approvedIds.add(id);
      }
    }
  }

  return approvedIds;
}

/**
 * 写侧断言：已有任意一位审批人同意时，抛出中文 ConflictException 阻止撤回。
 */
export async function assertCanWithdrawApprovalInstanceBeforeFirstApproval(
  client: ApprovalWithdrawalPrismaClient | null | undefined,
  instance: ApprovalWithdrawalInstanceLike | null | undefined,
  message: string = APPROVAL_WITHDRAWAL_BLOCKED_AFTER_APPROVAL_MESSAGE
): Promise<void> {
  const allowed = await canWithdrawApprovalInstanceBeforeFirstApproval(client, instance);
  if (!allowed) {
    throw new ConflictException(message);
  }
}
