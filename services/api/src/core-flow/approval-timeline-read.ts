import {
  isParallelDutyNotificationEvent,
  isRegisteredPaymentExecutionNotificationEvent,
  isSpotParallelPurchaseNotificationEvent
} from "../approval/parallel-approval-protocol";
import {
  RETIRED_ROLE_LABELS,
  ROLE_LABELS,
  type ApprovalTimelineItemReadModel
} from "@jiangkong/shared-domain";

interface ApprovalTimelinePrisma {
  approvalInstance?: {
    findFirst(args: {
      where: { businessType: string; businessId: string };
      orderBy: { createdAt: "desc" };
      select: { id: true };
    }): Promise<{ id: string } | null>;
  };
  approvalActionLog?: {
    findMany(args: {
      where: { approvalInstanceId: string };
      orderBy: { createdAt: "asc" };
    }): Promise<
      Array<{
        id: string;
        action: string;
        actorUserId: string;
        comment: string | null;
        metadata: unknown;
        approvedRoleKey: string | null;
        representedUserId: string | null;
        createdAt: Date;
      }>
    >;
  };
  user?: {
    findMany(args: {
      where: { id: { in: string[] } };
      select: { id: true; name: true };
    }): Promise<Array<{ id: string; name: string }>>;
  };
}

const ACTION_LABELS: Record<string, string> = {
  submit: "提交审批",
  approve: "同意",
  reject: "驳回",
  reject_previous: "退回上一节点",
  return_to_previous: "退回上一节点",
  return_to_applicant: "退回申请人",
  withdraw: "撤回",
  remind: "催办",
  transfer: "转交",
  delegate: "委托",
  node_skipped: "已跳过"
};

export async function approvalTimelineForBusiness(
  prisma: unknown,
  businessType: string,
  businessId: string
): Promise<ApprovalTimelineItemReadModel[]> {
  const client = prisma as ApprovalTimelinePrisma;
  if (!client.approvalInstance || !client.approvalActionLog) {
    return [];
  }

  const instance = await client.approvalInstance.findFirst({
    where: { businessType, businessId },
    orderBy: { createdAt: "desc" },
    select: { id: true }
  });
  if (!instance) {
    return [];
  }

  const logs = await client.approvalActionLog.findMany({
    where: { approvalInstanceId: instance.id },
    orderBy: { createdAt: "asc" }
  });
  const actorUserIds = Array.from(new Set(logs.map((log) => log.actorUserId)));
  const users = client.user && actorUserIds.length
    ? await client.user.findMany({
        where: { id: { in: actorUserIds } },
        select: { id: true, name: true }
      })
    : [];
  const userNameById = new Map(users.map((user) => [user.id, user.name]));

  return logs.filter(log => !isParallelDutyNotificationEvent(log) && !isSpotParallelPurchaseNotificationEvent(log) && !isRegisteredPaymentExecutionNotificationEvent(log)).map((log) => ({
    id: log.id,
    action: log.action,
    actionLabel: ACTION_LABELS[log.action] ?? "审批动作未读取",
    actorUserId: log.actorUserId,
    actorName: userNameById.get(log.actorUserId) ?? "审批人未读取",
    comment: log.comment ?? null,
    nodeName: metadataString(log.metadata, "nodeName") ?? metadataString(log.metadata, "fromNodeName"),
    roleName: roleLabel(log.approvedRoleKey ?? metadataString(log.metadata, "approvedRoleKey")),
    selfReview: metadataBoolean(log.metadata, "selfReview"),
    selfReviewReason:
      metadataBoolean(log.metadata, "selfReview")
        ? metadataString(log.metadata, "selfReviewReason")?.trim() ?? null
        : null,
    createdAt: log.createdAt.toISOString()
  }));
}

function metadataBoolean(metadata: unknown, key: string): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return false;
  }
  return (metadata as Record<string, unknown>)[key] === true;
}

function roleLabel(roleKey: string | null): string | null {
  if (!roleKey) {
    return null;
  }

  if (Object.hasOwn(ROLE_LABELS, roleKey)) {
    return ROLE_LABELS[roleKey as keyof typeof ROLE_LABELS];
  }
  if (Object.hasOwn(RETIRED_ROLE_LABELS, roleKey)) {
    return RETIRED_ROLE_LABELS[roleKey as keyof typeof RETIRED_ROLE_LABELS];
  }
  return "审批角色未读取";
}

function metadataString(metadata: unknown, key: string): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }

  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value : null;
}
