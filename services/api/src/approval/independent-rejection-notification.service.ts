import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { Prisma, type AuditLog } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { ApprovalSmsService } from "./approval-sms.service";
import {
  resolveSmsDomainFromBusinessType,
  type ApprovalSmsDomain,
  type ApprovalSmsTemplateKind
} from "./approval-sms-template-routing";
import {
  auditDutyNoticeId,
  auditDutyNoticeStatus,
  dispatchAuditDutyNotices,
  retryFailedAuditDutyNotice,
  type DutyDispatchMessage
} from "./audit-duty-notification-delivery";

export const INDEPENDENT_REJECTION_NOTIFICATION_KIND = "independent_rejection_duty_notification";

export interface QueueIndependentRejectionInput {
  domain: ApprovalSmsDomain;
  reviewKind: string;
  businessId: string;
  recipientUserId: string | null | undefined;
  actorUserId: string;
  eventKey: string;
}

export interface QueueIndependentDutyInput {
  domain: ApprovalSmsDomain;
  reviewKind: string;
  businessId: string;
  recipientUserIds: readonly (string | null | undefined)[];
  actorUserId: string;
  eventKey: string;
}

@Injectable()
export class IndependentRejectionNotificationService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private readonly logger = new Logger(IndependentRejectionNotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sms: ApprovalSmsService
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test" || process.env.SKIP_DATABASE_CONNECT === "true" || !this.sms.available()) return;
    this.timer = setInterval(() => {
      void this.afterCommit();
    }, 60_000);
    this.timer.unref();
    void this.afterCommit();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async queueRejection(tx: Prisma.TransactionClient, input: QueueIndependentRejectionInput): Promise<boolean> {
    const recipientId = input.recipientUserId?.trim();
    if (!recipientId || recipientId === input.actorUserId) return false;
    const inserted = await tx.auditLog.createMany({
      skipDuplicates: true,
      data: [
        {
          id: auditDutyNoticeId(
            INDEPENDENT_REJECTION_NOTIFICATION_KIND,
            "rejected",
            input.reviewKind,
            input.businessId,
            input.eventKey,
            recipientId
          ),
          action: "queued",
          businessType: INDEPENDENT_REJECTION_NOTIFICATION_KIND,
          businessId: input.businessId,
          actorUserId: input.actorUserId,
          metadata: {
            domain: input.domain,
            kind: "rejected",
            reviewKind: input.reviewKind,
            recipientId,
            eventKey: input.eventKey
          }
        }
      ]
    });
    return inserted.count > 0;
  }

  async queueDuty(tx: Prisma.TransactionClient, input: QueueIndependentDutyInput): Promise<boolean> {
    const recipients = [...new Set(input.recipientUserIds.map(id => id?.trim()).filter((id): id is string => Boolean(id)))];
    if (!recipients.length) return false;
    const inserted = await tx.auditLog.createMany({
      skipDuplicates: true,
      data: recipients.map(recipientId => ({
        id: auditDutyNoticeId(
          INDEPENDENT_REJECTION_NOTIFICATION_KIND,
          "duty",
          input.reviewKind,
          input.businessId,
          input.eventKey,
          recipientId
        ),
        action: "queued",
        businessType: INDEPENDENT_REJECTION_NOTIFICATION_KIND,
        businessId: input.businessId,
        actorUserId: input.actorUserId,
        metadata: {
          domain: input.domain,
          kind: "duty",
          reviewKind: input.reviewKind,
          recipientId,
          eventKey: input.eventKey
        }
      }))
    });
    return inserted.count > 0;
  }

  async afterCommit() {
    try {
      await dispatchAuditDutyNotices(
        this.prisma,
        this.sms,
        INDEPENDENT_REJECTION_NOTIFICATION_KIND,
        (tx, id) => this.lockKey(tx, id),
        (tx, intent) => this.currentMessage(tx, intent)
      );
    } catch {
      this.logger.warn("独立审核退回与待办短信暂未完成，保留记录以供核对");
    }
  }

  status(businessId: string, actorId: string) {
    return auditDutyNoticeStatus(this.noticeAccess(), businessId, actorId);
  }

  async retry(businessId: string, actorId: string, attemptId: string) {
    const result = await retryFailedAuditDutyNotice(this.noticeAccess(), businessId, actorId, attemptId);
    if (result.enqueued) await this.afterCommit();
    return (await this.status(businessId, actorId)) ?? result.status;
  }

  private noticeAccess() {
    return {
      prisma: this.prisma,
      sms: this.sms,
      kind: INDEPENDENT_REJECTION_NOTIFICATION_KIND,
      lockDuty: (tx: Prisma.TransactionClient, id: string) => this.lockKey(tx, id),
      currentMessage: (tx: Prisma.TransactionClient, intent: AuditLog) => this.currentMessage(tx, intent)
    };
  }

  private async lockKey(tx: Prisma.TransactionClient, businessId: string) {
    const key = `${INDEPENDENT_REJECTION_NOTIFICATION_KIND}:${businessId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  private async currentMessage(tx: Prisma.TransactionClient, intent: AuditLog): Promise<DutyDispatchMessage | null> {
    const data = intent.metadata as Prisma.JsonObject | null;
    if (!intent.businessId || typeof data?.recipientId !== "string") return null;
    const reviewKind = typeof data.reviewKind === "string" ? data.reviewKind : "";
    const rawKind = data.kind === "duty" || data.kind === "rejected" ? (data.kind as ApprovalSmsTemplateKind) : "rejected";
    const domain =
      typeof data.domain === "string" &&
      ["contract", "settlement", "payment", "procurement", "expense", "fund_ledger", "generic"].includes(data.domain)
        ? (data.domain as ApprovalSmsDomain)
        : resolveSmsDomainFromBusinessType(reviewKind);

    if (rawKind === "duty" && reviewKind === "signed_settlement") {
      const settlement = await tx.signedContractSettlement.findUnique({
        where: { id: intent.businessId },
        select: { state: true }
      });
      if (!settlement || settlement.state !== "pending_review") return null;
    }

    const user = await tx.user.findUnique({
      where: { id: data.recipientId },
      select: { isActive: true, phone: true }
    });
    if (!user?.isActive) return null;
    return {
      phone: user.phone ?? "",
      smsRoute: { domain, kind: rawKind }
    };
  }
}
