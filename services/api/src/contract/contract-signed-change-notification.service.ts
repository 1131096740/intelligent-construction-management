import { Injectable } from "@nestjs/common";
import { Prisma, type AuditLog } from "@prisma/client";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import {
  auditDutyNoticeId,
  type DutyDispatchMessage
} from "../approval/audit-duty-notification-delivery";
import type { DutyManualRemindMatch } from "../approval/duty-notification-outbox-dispatcher";
import { AuditDutyNotificationServiceBase } from "../approval/duty-notification-polling.base";
import { PrismaService } from "../database/prisma.service";
import type { OperationalWriteModule } from "../operational-write-freeze/operational-write-freeze.registry";
import { resolveGovernedFinalArchiveAccess } from "./contract-final-archive-access";

export const CONTRACT_SIGNED_CHANGE_NOTIFICATION_KIND =
  "contract_signed_change_duty_notification";

const KIND = CONTRACT_SIGNED_CHANGE_NOTIFICATION_KIND;

export interface QueueContractSignedChangeDutyInput {
  changeId: string;
  contractId: string;
  projectId: string;
  baseVersionId: string;
  sequenceNo: number;
  actorUserId: string;
  eventKey?: string;
}

export interface QueueContractSignedChangeRejectionInput {
  changeId: string;
  contractId: string;
  projectId: string;
  baseVersionId: string;
  sequenceNo: number;
  recipientUserId: string | null | undefined;
  actorUserId: string;
  eventKey?: string;
}

@Injectable()
export class ContractSignedChangeNotificationService extends AuditDutyNotificationServiceBase {
  protected readonly noticeKind = KIND;
  protected readonly afterCommitWarnMessage =
    "已签合同补充协议复核待办短信暂未完成，保留记录以供核对";

  protected override get writeFreezeModules(): readonly OperationalWriteModule[] {
    return ["contract"];
  }

  constructor(prisma: PrismaService, sms: ApprovalSmsService) {
    super(prisma, sms);
  }

  protected override resolveManualRemindMatch(intent: AuditLog): DutyManualRemindMatch | undefined {
    const data = intent.metadata as Prisma.JsonObject | null;
    if (!intent.businessId || data?.kind !== "duty") return undefined;
    return {
      kind: "independent_review",
      independentId: `independent:contract_signed_change:${intent.businessId}`,
      nodeIndex: 0
    };
  }

  async queueDuty(
    tx: Prisma.TransactionClient,
    input: QueueContractSignedChangeDutyInput
  ): Promise<boolean> {
    const recipients = await this.loadEligibleDirectorIds(tx);
    if (!recipients.length) return false;
    const inserted = await tx.auditLog.createMany({
      skipDuplicates: true,
      data: recipients.map((recipientId) => ({
        id: input.eventKey
          ? auditDutyNoticeId(KIND, "duty", input.changeId, input.eventKey, recipientId)
          : auditDutyNoticeId(KIND, "duty", input.changeId, recipientId),
        action: "queued",
        businessType: KIND,
        businessId: input.changeId,
        actorUserId: input.actorUserId,
        metadata: {
          kind: "duty",
          stage: "duty",
          changeId: input.changeId,
          contractId: input.contractId,
          projectId: input.projectId,
          baseVersionId: input.baseVersionId,
          sequenceNo: input.sequenceNo,
          recipientId
        }
      }))
    });
    return inserted.count > 0;
  }

  async queueRejection(
    tx: Prisma.TransactionClient,
    input: QueueContractSignedChangeRejectionInput
  ): Promise<boolean> {
    const recipientId = input.recipientUserId?.trim();
    if (!recipientId || recipientId === input.actorUserId) return false;
    const inserted = await tx.auditLog.createMany({
      skipDuplicates: true,
      data: [
        {
          id: input.eventKey
            ? auditDutyNoticeId(KIND, "rejected", input.changeId, input.eventKey, recipientId)
            : auditDutyNoticeId(KIND, "rejected", input.changeId, recipientId),
          action: "queued",
          businessType: KIND,
          businessId: input.changeId,
          actorUserId: input.actorUserId,
          metadata: {
            kind: "rejected",
            stage: "correction",
            changeId: input.changeId,
            contractId: input.contractId,
            projectId: input.projectId,
            baseVersionId: input.baseVersionId,
            sequenceNo: input.sequenceNo,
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
    const key = `${KIND}:${businessId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  protected async buildNoticeMessage(
    tx: Prisma.TransactionClient,
    intent: AuditLog
  ): Promise<DutyDispatchMessage | null> {
    const data = intent.metadata as Prisma.JsonObject | null;
    const changeId = intent.businessId;
    if (!changeId || !data || typeof data.recipientId !== "string") return null;
    const recipientId = data.recipientId;
    const kind = data.kind === "rejected" ? "rejected" : "duty";

    const contractId = typeof data.contractId === "string" ? data.contractId : null;
    const projectId = typeof data.projectId === "string" ? data.projectId : null;
    const baseVersionId =
      typeof data.baseVersionId === "string" ? data.baseVersionId : null;
    if (!contractId || !projectId || !baseVersionId) return null;

    const [project, contract] = await Promise.all([
      tx.project.findUnique({ where: { id: projectId }, select: { isActive: true } }),
      tx.contract.findUnique({
        where: { id: contractId },
        select: { id: true, projectId: true, voidedAt: true }
      })
    ]);
    if (!project?.isActive || !contract || contract.voidedAt || contract.projectId !== projectId) {
      return null;
    }

    const status = await this.loadCurrentSignedChangeStatus(tx, {
      changeId,
      contractId,
      projectId,
      baseVersionId
    });
    if (kind === "duty") {
      if (status !== "pending_review") return null;

      const access = await resolveGovernedFinalArchiveAccess(tx, {
        actorUserId: recipientId,
        projectId,
        handlerUserId: recipientId
      });
      if (!access.canConfirm) return null;
    } else if (status !== "rejected") {
      return null;
    }

    const user = await tx.user.findUnique({
      where: { id: recipientId },
      select: { isActive: true, phone: true }
    });
    if (!user?.isActive) return null;

    return {
      phone: user.phone ?? "",
      smsRoute: { domain: "contract", kind }
    };
  }

  private async loadEligibleDirectorIds(tx: Prisma.TransactionClient): Promise<string[]> {
    if (
      typeof tx.position?.findUnique !== "function" ||
      typeof tx.userPosition?.findMany !== "function" ||
      typeof tx.user?.findMany !== "function"
    ) {
      return [];
    }
    const [directorPosition, superAdminPosition] = await Promise.all([
      tx.position.findUnique({ where: { key: "contract_director" }, select: { id: true } }),
      tx.position.findUnique({ where: { key: "super_admin" }, select: { id: true } })
    ]);
    if (!directorPosition) return [];

    const assignments = await tx.userPosition.findMany({
      where: { positionId: directorPosition.id, projectId: null },
      select: { userId: true }
    });
    const candidateIds = [...new Set(assignments.map((row) => row.userId))];
    if (!candidateIds.length) return [];

    const superAdminAssignments = superAdminPosition
      ? await tx.userPosition.findMany({
          where: {
            positionId: superAdminPosition.id,
            projectId: null,
            userId: { in: candidateIds }
          },
          select: { userId: true }
        })
      : [];
    const superAdminIds = new Set(superAdminAssignments.map((row) => row.userId));
    const filteredIds = candidateIds.filter((id) => !superAdminIds.has(id));
    if (!filteredIds.length) return [];

    const activeUsers = await tx.user.findMany({
      where: { id: { in: filteredIds }, isActive: true },
      select: { id: true }
    });
    return activeUsers.map((user) => user.id);
  }

  private async loadCurrentSignedChangeStatus(
    tx: Prisma.TransactionClient,
    params: {
      changeId: string;
      contractId: string;
      projectId: string;
      baseVersionId: string;
    }
  ): Promise<string | null> {
    try {
      const rows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT * FROM public.jg_list_contract_signed_changes_v1(
          ${params.baseVersionId}::text,
          ${params.projectId}::text,
          ${params.contractId}::text
        )
      `;
      const matched = Array.isArray(rows)
        ? rows.find((row) => row.id === params.changeId)
        : undefined;
      return matched?.status ?? null;
    } catch (error) {
      const isMissingFunction =
        (error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2010" &&
          error.meta?.code === "42883") ||
        (error instanceof Error && /42883|does not exist/u.test(error.message));
      if (!isMissingFunction || typeof tx.contractSignedChange?.findUnique !== "function") {
        throw error;
      }
      const row = await tx.contractSignedChange.findUnique({
        where: { id: params.changeId },
        select: { status: true }
      });
      return row?.status ?? null;
    }
  }
}
