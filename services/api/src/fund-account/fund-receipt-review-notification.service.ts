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

export const FUND_RECEIPT_REVIEW_NOTIFICATION_KIND =
  "fund_receipt_review_duty_notification";

const KIND = FUND_RECEIPT_REVIEW_NOTIFICATION_KIND;

export type FundReceiptReviewKind =
  | "project_cash_return"
  | "fund_advance_receipt"
  | "non_operating_income"
  | "offline_paid_backfill"
  | "contract_legacy_debt_offset"
  | "company_pool_receipt";

const VALID_REVIEW_KINDS = new Set<string>([
  "project_cash_return",
  "fund_advance_receipt",
  "non_operating_income",
  "offline_paid_backfill",
  "contract_legacy_debt_offset",
  "company_pool_receipt"
]);

export interface QueueFundReceiptPendingReviewInput {
  reviewKind: FundReceiptReviewKind;
  businessId: string;
  revision: number;
  actorUserId: string;
  excludeSelfSubmit?: boolean;
}

export interface QueueFundReceiptReturnedInput {
  reviewKind: FundReceiptReviewKind;
  businessId: string;
  revision: number;
  recipientUserId: string | null | undefined;
  actorUserId: string;
}

@Injectable()
export class FundReceiptReviewNotificationService extends AuditDutyNotificationServiceBase {
  protected readonly noticeKind = KIND;
  protected readonly afterCommitWarnMessage =
    "资金历史收款与线下补录复核待办短信暂未完成，保留记录以供核对";

  protected override get writeFreezeModules(): readonly OperationalWriteModule[] {
    return ["finance"];
  }

  constructor(prisma: PrismaService, sms: ApprovalSmsService) {
    super(prisma, sms);
  }

  protected override resolveManualRemindMatch(intent: AuditLog): DutyManualRemindMatch | undefined {
    const data = intent.metadata as Prisma.JsonObject | null;
    if (!intent.businessId || data?.kind !== "duty") return undefined;
    const reviewKind = typeof data.reviewKind === "string" ? data.reviewKind : "";
    if (!VALID_REVIEW_KINDS.has(reviewKind)) return undefined;
    return {
      kind: "independent_review",
      independentId: `independent:${reviewKind}:${intent.businessId}`,
      nodeIndex: 0
    };
  }

  async queuePendingReview(
    tx: Prisma.TransactionClient,
    input: QueueFundReceiptPendingReviewInput
  ): Promise<boolean> {
    const holders = await this.loadActiveGlobalFinanceDirectorIds(tx);
    const recipients = input.excludeSelfSubmit
      ? holders.filter((id) => id !== input.actorUserId)
      : holders;
    if (!recipients.length) return false;

    const inserted = await tx.auditLog.createMany({
      skipDuplicates: true,
      data: recipients.map((recipientId) => ({
        id: auditDutyNoticeId(
          KIND,
          "duty",
          input.reviewKind,
          input.businessId,
          `rev:${input.revision}`,
          recipientId
        ),
        action: "queued",
        businessType: KIND,
        businessId: input.businessId,
        actorUserId: input.actorUserId,
        metadata: {
          kind: "duty",
          stage: "duty",
          reviewKind: input.reviewKind,
          revision: input.revision,
          recipientId
        }
      }))
    });
    return inserted.count > 0;
  }

  async queueReturned(
    tx: Prisma.TransactionClient,
    input: QueueFundReceiptReturnedInput
  ): Promise<boolean> {
    const recipientId = input.recipientUserId?.trim();
    if (!recipientId || recipientId === input.actorUserId) return false;

    const inserted = await tx.auditLog.createMany({
      skipDuplicates: true,
      data: [
        {
          id: auditDutyNoticeId(
            KIND,
            "rejected",
            input.reviewKind,
            input.businessId,
            `rev:${input.revision}`,
            recipientId
          ),
          action: "queued",
          businessType: KIND,
          businessId: input.businessId,
          actorUserId: input.actorUserId,
          metadata: {
            kind: "rejected",
            stage: "correction",
            reviewKind: input.reviewKind,
            revision: input.revision,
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
    const businessId = intent.businessId;
    if (!businessId || !data || typeof data.recipientId !== "string") return null;

    const reviewKind = typeof data.reviewKind === "string" ? data.reviewKind : "";
    if (!VALID_REVIEW_KINDS.has(reviewKind)) return null;

    const recipientId = data.recipientId;
    const kind = data.kind === "rejected" ? "rejected" : "duty";
    const expectedRevision = typeof data.revision === "number" ? data.revision : null;

    const record = await this.loadRecordState(
      tx,
      reviewKind as FundReceiptReviewKind,
      businessId
    );
    if (!record) return null;

    if (kind === "duty") {
      if (record.status !== "pending_review") return null;
      if (expectedRevision !== null && record.revision !== expectedRevision) return null;
      const directors = await this.loadActiveGlobalFinanceDirectorIds(tx);
      if (!directors.includes(recipientId)) return null;
    } else {
      if (record.status !== "returned") return null;
      if (expectedRevision !== null && record.revision !== expectedRevision) return null;
    }

    const user = await tx.user.findUnique({
      where: { id: recipientId },
      select: { isActive: true, phone: true }
    });
    if (!user?.isActive) return null;

    return {
      phone: user.phone ?? "",
      smsRoute: { domain: "fund_ledger", kind }
    };
  }

  private async loadRecordState(
    tx: Prisma.TransactionClient,
    reviewKind: FundReceiptReviewKind,
    businessId: string
  ): Promise<{ status: string; revision: number } | null> {
    switch (reviewKind) {
      case "project_cash_return":
        return tx.projectCashReturnRegistration.findUnique({
          where: { id: businessId },
          select: { status: true, revision: true }
        });
      case "fund_advance_receipt":
        return tx.registeredFundAdvanceReceipt.findUnique({
          where: { id: businessId },
          select: { status: true, revision: true }
        });
      case "non_operating_income":
        return tx.nonOperatingIncomeRegistration.findUnique({
          where: { id: businessId },
          select: { status: true, revision: true }
        });
      case "offline_paid_backfill":
        return tx.offlinePaidBackfillRecord.findUnique({
          where: { id: businessId },
          select: { status: true, revision: true }
        });
      case "contract_legacy_debt_offset":
        return tx.contractLegacyDebtOffset.findUnique({
          where: { id: businessId },
          select: { status: true, revision: true }
        });
      case "company_pool_receipt":
        return tx.companyPoolReceipt.findUnique({
          where: { id: businessId },
          select: { status: true, revision: true }
        });
      default:
        return null;
    }
  }

  private async loadActiveGlobalFinanceDirectorIds(
    tx: Prisma.TransactionClient
  ): Promise<string[]> {
    if (
      typeof tx.position?.findMany !== "function" ||
      typeof tx.userPosition?.findMany !== "function" ||
      typeof tx.user?.findMany !== "function"
    ) {
      return [];
    }
    const positions = await tx.position.findMany({
      where: { key: "finance_director" },
      select: { id: true }
    });
    if (!positions.length) return [];

    const assignments = await tx.userPosition.findMany({
      where: {
        projectId: null,
        positionId: { in: positions.map((position) => position.id) }
      },
      select: { userId: true }
    });
    const candidateIds = [...new Set(assignments.map((row) => row.userId))];
    if (!candidateIds.length) return [];

    const activeUsers = await tx.user.findMany({
      where: { id: { in: candidateIds }, isActive: true },
      select: { id: true }
    });
    return activeUsers.map((user) => user.id);
  }
}
