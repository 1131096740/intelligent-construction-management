import { Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { AuditLog, Prisma } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import type { ApprovalSmsService } from "./approval-sms.service";
import {
  auditDutyNoticeStatus,
  dispatchAuditDutyNotices,
  retryFailedAuditDutyNotice,
  type DutyDispatchMessage
} from "./audit-duty-notification-delivery";

export const DUTY_NOTIFICATION_POLL_INTERVAL_MS = 60_000;

export abstract class DutyNotificationPollingBase implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  protected readonly logger: Logger;

  protected constructor(
    protected readonly prisma: PrismaService,
    protected readonly sms: ApprovalSmsService,
    loggerContext?: string
  ) {
    this.logger = new Logger(loggerContext ?? new.target.name);
  }

  protected canStartPolling(): boolean {
    return this.sms.available();
  }

  protected abstract runPollingTick(): Promise<void>;

  onModuleInit() {
    if (
      process.env.NODE_ENV === "test" ||
      process.env.SKIP_DATABASE_CONNECT === "true" ||
      !this.canStartPolling()
    ) {
      return;
    }
    this.timer = setInterval(() => {
      void this.runPollingTick();
    }, DUTY_NOTIFICATION_POLL_INTERVAL_MS);
    this.timer.unref();
    void this.runPollingTick();
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  protected async runAfterCommit(warnMessage: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch {
      this.logger.warn(warnMessage);
    }
  }
}

export abstract class AuditDutyNotificationServiceBase extends DutyNotificationPollingBase {
  protected abstract readonly noticeKind: string;
  protected abstract readonly afterCommitWarnMessage: string;

  protected abstract lockNoticeDuty(
    tx: Prisma.TransactionClient,
    businessId: string
  ): Promise<void>;

  protected abstract buildNoticeMessage(
    tx: Prisma.TransactionClient,
    intent: AuditLog
  ): Promise<DutyDispatchMessage | null>;

  protected prepareNoticeAudit?(
    tx: Prisma.TransactionClient,
    intent: AuditLog,
    id: string,
    action: string
  ): Promise<void>;

  protected noticeAccess(scope?: Readonly<Record<string, string | number>>) {
    const prepareAudit = this.prepareNoticeAudit
      ? (tx: Prisma.TransactionClient, intent: AuditLog, id: string, action: string) =>
          this.prepareNoticeAudit!(tx, intent, id, action)
      : undefined;
    return {
      prisma: this.prisma,
      sms: this.sms,
      kind: this.noticeKind,
      lockDuty: (tx: Prisma.TransactionClient, businessId: string) =>
        this.lockNoticeDuty(tx, businessId),
      currentMessage: (tx: Prisma.TransactionClient, intent: AuditLog) =>
        this.buildNoticeMessage(tx, intent),
      ...(prepareAudit ? { prepareAudit } : {}),
      ...(scope ? { scope } : {})
    };
  }

  protected runPollingTick(): Promise<void> {
    return this.afterCommit();
  }

  async afterCommit(): Promise<void> {
    try {
      const access = this.noticeAccess();
      await dispatchAuditDutyNotices(
        this.prisma,
        this.sms,
        this.noticeKind,
        access.lockDuty,
        access.currentMessage,
        access.prepareAudit
      );
    } catch {
      this.logger.warn(this.afterCommitWarnMessage);
    }
  }

  protected readAuditNoticeStatus(
    businessId: string,
    actorId: string,
    scope?: Readonly<Record<string, string | number>>
  ) {
    return auditDutyNoticeStatus(this.noticeAccess(scope), businessId, actorId);
  }

  protected async retryAuditNotice(
    businessId: string,
    actorId: string,
    attemptId: string,
    options?: {
      awaitAfterCommit?: boolean;
      scope?: Readonly<Record<string, string | number>>;
    }
  ) {
    const result = await retryFailedAuditDutyNotice(
      this.noticeAccess(options?.scope),
      businessId,
      actorId,
      attemptId
    );
    if (result.enqueued) {
      if (options?.awaitAfterCommit) {
        await this.afterCommit();
        return (await this.readAuditNoticeStatus(businessId, actorId, options.scope)) ?? result.status;
      }
      void this.afterCommit();
    }
    return result.status;
  }
}
