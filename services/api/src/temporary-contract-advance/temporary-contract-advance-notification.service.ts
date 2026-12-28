import { Injectable } from "@nestjs/common";
import { Prisma, type AuditLog } from "@prisma/client";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import {
  approvalRoundReturnEpoch,
  auditDutyNoticeId,
  dutyNodeDedupKey,
  type DutyDispatchMessage
} from "../approval/audit-duty-notification-delivery";
import type { DutyManualRemindMatch } from "../approval/duty-notification-outbox-dispatcher";
import { AuditDutyNotificationServiceBase } from "../approval/duty-notification-polling.base";
import {
  activeApprovalNodeIndexes,
  isApprovalDutyComplete
} from "../approval/parallel-approval-protocol";
import { loadEffectiveProjectApprovalAssignments } from "../approval/project-approval-assignments";
import { PrismaService } from "../database/prisma.service";
import type { OperationalWriteModule } from "../operational-write-freeze/operational-write-freeze.registry";
import {
  TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
  TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE
} from "./temporary-contract-advance.domain";

export const TEMPORARY_CONTRACT_ADVANCE_NOTIFICATION_KIND =
  "temporary_contract_advance_duty_notification";

const KIND = TEMPORARY_CONTRACT_ADVANCE_NOTIFICATION_KIND;

const SUPPORTED_BUSINESS_TYPES = new Set<string>([
  TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
  TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE
]);

type FrozenNodeLike = {
  roleKeys?: unknown;
  approvedRoleKeys?: unknown;
};

export interface QueueTemporaryContractAdvanceNoticeInput {
  roundId: string;
  actorUserId: string;
  anchor?: string;
}

@Injectable()
export class TemporaryContractAdvanceNotificationService extends AuditDutyNotificationServiceBase {
  protected readonly noticeKind = KIND;
  protected readonly afterCommitWarnMessage =
    "待补合同暂付款审批待办短信暂未完成，保留记录以供核对";

  protected override get writeFreezeModules(): readonly OperationalWriteModule[] {
    return ["payment"];
  }

  constructor(prisma: PrismaService, sms: ApprovalSmsService) {
    super(prisma, sms);
  }

  protected override resolveManualRemindMatch(
    intent: AuditLog
  ): DutyManualRemindMatch | undefined {
    const data = intent.metadata as Prisma.JsonObject | null;
    if (
      !intent.businessId ||
      !data ||
      data.stage !== "duty" ||
      typeof data.nodeIndex !== "number"
    ) {
      return undefined;
    }
    return {
      kind: "approval_instance",
      approvalInstanceId: intent.businessId,
      nodeIndex: data.nodeIndex
    };
  }

  async queueDuty(
    tx: Prisma.TransactionClient,
    input: QueueTemporaryContractAdvanceNoticeInput
  ): Promise<boolean> {
    const round = await tx.approvalInstance.findUnique({
      where: { id: input.roundId }
    });
    if (
      !round ||
      round.status !== "in_progress" ||
      !SUPPORTED_BUSINESS_TYPES.has(round.businessType)
    ) {
      return false;
    }

    const target = await this.loadPendingTarget(tx, round.businessType, round.businessId);
    if (!target) return false;

    const nodes = Array.isArray(round.frozenNodes)
      ? (round.frozenNodes as FrozenNodeLike[])
      : [];
    const activeIndexes = activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex);
    const returnEpoch = await approvalRoundReturnEpoch(tx, round.id);
    const rows: Prisma.AuditLogCreateManyInput[] = [];

    for (const nodeIndex of activeIndexes) {
      const node = nodes[nodeIndex];
      if (!node || isApprovalDutyComplete(node)) continue;
      const roleKeys = Array.isArray(node.roleKeys)
        ? node.roleKeys.filter((item): item is string => typeof item === "string")
        : [];
      if (!roleKeys.length) continue;

      const dedupKey = dutyNodeDedupKey(nodeIndex, returnEpoch);
      const recipients = await this.loadEligibleRecipients(tx, target.projectId, roleKeys);
      for (const recipientId of recipients) {
        rows.push({
          id: input.anchor
            ? auditDutyNoticeId(KIND, round.id, "duty", dedupKey, input.anchor, recipientId)
            : auditDutyNoticeId(KIND, round.id, "duty", dedupKey, recipientId),
          action: "queued",
          businessType: KIND,
          businessId: round.id,
          actorUserId: input.actorUserId,
          metadata: {
            kind: "duty",
            stage: "duty",
            roundId: round.id,
            businessType: round.businessType,
            targetBusinessId: round.businessId,
            projectId: target.projectId,
            nodeIndex,
            recipientId,
            ...(returnEpoch > 0 ? { returnEpoch } : {})
          }
        });
      }
    }

    if (!rows.length) return false;
    const inserted = await tx.auditLog.createMany({ skipDuplicates: true, data: rows });
    return inserted.count > 0;
  }

  async queueRejection(
    tx: Prisma.TransactionClient,
    input: QueueTemporaryContractAdvanceNoticeInput
  ): Promise<boolean> {
    const round = await tx.approvalInstance.findUnique({
      where: { id: input.roundId }
    });
    if (
      !round ||
      !SUPPORTED_BUSINESS_TYPES.has(round.businessType) ||
      !["rejected", "returned"].includes(round.status)
    ) {
      return false;
    }
    const recipientId = round.applicantUserId?.trim();
    if (!recipientId || recipientId === input.actorUserId) return false;

    const inserted = await tx.auditLog.createMany({
      skipDuplicates: true,
      data: [
        {
          id: auditDutyNoticeId(KIND, round.id, "correction", recipientId),
          action: "queued",
          businessType: KIND,
          businessId: round.id,
          actorUserId: input.actorUserId,
          metadata: {
            kind: "rejected",
            stage: "correction",
            roundId: round.id,
            businessType: round.businessType,
            targetBusinessId: round.businessId,
            recipientId
          }
        }
      ]
    });
    return inserted.count > 0;
  }

  protected async lockNoticeDuty(
    tx: Prisma.TransactionClient,
    businessId: string
  ): Promise<void> {
    await tx.$queryRaw(
      Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${businessId} FOR UPDATE`
    );
  }

  protected async buildNoticeMessage(
    tx: Prisma.TransactionClient,
    intent: AuditLog
  ): Promise<DutyDispatchMessage | null> {
    const data = intent.metadata as Prisma.JsonObject | null;
    const roundId = intent.businessId;
    if (!roundId || !data || typeof data.recipientId !== "string") return null;

    const round = await tx.approvalInstance.findUnique({ where: { id: roundId } });
    if (!round || !SUPPORTED_BUSINESS_TYPES.has(round.businessType)) return null;

    const recipientId = data.recipientId;
    const isCorrection = data.stage === "correction" || data.kind === "rejected";

    if (isCorrection) {
      if (
        !["rejected", "returned"].includes(round.status) ||
        round.applicantUserId !== recipientId
      ) {
        return null;
      }
    } else {
      if (round.status !== "in_progress" || typeof data.nodeIndex !== "number") {
        return null;
      }
      const target = await this.loadPendingTarget(tx, round.businessType, round.businessId);
      if (!target) return null;

      const nodes = Array.isArray(round.frozenNodes)
        ? (round.frozenNodes as FrozenNodeLike[])
        : [];
      const activeIndexes = activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex);
      if (!activeIndexes.includes(data.nodeIndex)) return null;
      if (
        typeof data.returnEpoch === "number" &&
        Number.isInteger(data.returnEpoch) &&
        data.returnEpoch !== (await approvalRoundReturnEpoch(tx, round.id))
      ) {
        return null;
      }

      const node = nodes[data.nodeIndex];
      if (!node || isApprovalDutyComplete(node)) return null;

      const roleKeys = Array.isArray(node.roleKeys)
        ? node.roleKeys.filter((item): item is string => typeof item === "string")
        : [];
      if (!roleKeys.length) return null;

      const eligible = await this.loadEligibleRecipients(tx, target.projectId, roleKeys);
      if (!eligible.includes(recipientId)) return null;
    }

    const user = await tx.user.findUnique({
      where: { id: recipientId },
      select: { isActive: true, phone: true }
    });
    if (!user?.isActive) return null;

    return {
      phone: user.phone ?? "",
      smsRoute: { domain: "payment", kind: isCorrection ? "rejected" : "duty" }
    };
  }

  private async loadPendingTarget(
    tx: Prisma.TransactionClient,
    businessType: string,
    businessId: string
  ): Promise<{ projectId: string } | null> {
    let projectId: string | null = null;
    if (businessType === TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE) {
      const advance = await tx.temporaryContractAdvance.findUnique({
        where: { id: businessId },
        select: { projectId: true, status: true }
      });
      if (!advance || advance.status !== "approval_pending") return null;
      projectId = advance.projectId;
    } else if (businessType === TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE) {
      const conversion = await tx.temporaryContractAdvanceExpenseConversion.findUnique({
        where: { id: businessId },
        select: { status: true, advance: { select: { projectId: true } } }
      });
      if (!conversion || conversion.status !== "approval_pending") return null;
      projectId = conversion.advance.projectId;
    }
    if (!projectId) return null;
    const project = await tx.project.findUnique({
      where: { id: projectId },
      select: { isActive: true }
    });
    return project?.isActive ? { projectId } : null;
  }

  private async loadEligibleRecipients(
    tx: Prisma.TransactionClient,
    projectId: string,
    roleKeys: readonly string[]
  ): Promise<string[]> {
    const assignments = await loadEffectiveProjectApprovalAssignments(
      tx,
      projectId,
      roleKeys,
      undefined,
      false
    );
    const holders = [
      ...new Set(assignments.filter((row) => row.userIsActive).map((row) => row.userId))
    ];
    if (!holders.length) return [];

    const now = new Date();
    const delegates =
      typeof tx.approvalDelegation?.findMany === "function"
        ? await tx.approvalDelegation.findMany({
            where: {
              fromUserId: { in: holders },
              actionKey: null,
              resourceType: null,
              resourceId: null,
              enabled: true,
              startsAt: { lte: now },
              endsAt: { gt: now }
            },
            select: { toUserId: true }
          })
        : [];
    const candidateIds = [...new Set([...holders, ...delegates.map((row) => row.toUserId)])];
    const activeUsers = await tx.user.findMany({
      where: { id: { in: candidateIds }, isActive: true },
      select: { id: true }
    });
    const activeSet = new Set(activeUsers.map((user) => user.id));
    return candidateIds.filter((id) => activeSet.has(id));
  }
}
