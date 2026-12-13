import { Logger, type OnApplicationShutdown, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { AuditLog, Prisma } from "@prisma/client";
import {
  DUTY_NOTIFICATION_OUTBOX_CHANNEL,
  emitLocalWorkerWake,
  shouldRunBackgroundWorkers
} from "../common/background-worker-runtime";
import type { PrismaService } from "../database/prisma.service";
import type { OperationalWriteModule } from "../operational-write-freeze/operational-write-freeze.registry";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import type { ApprovalSmsService } from "./approval-sms.service";
import {
  auditDutyNoticeStatus,
  collectAuditDutyDigestCandidates,
  dispatchAuditDutyNotices,
  retryFailedAuditDutyNotice,
  type DutyDispatchMessage
} from "./audit-duty-notification-delivery";
import {
  DUTY_OUTBOX_IDLE_BASE_MS,
  getDutyNotificationOutboxDispatcher,
  type DutyBatchDispatchResult,
  type DutyDigestCandidate,
  type DutyManualRemindMatch
} from "./duty-notification-outbox-dispatcher";

/** Base idle interval of the unified DutyNotificationOutbox dispatcher (backs off up to 5 min). */
export const DUTY_NOTIFICATION_POLL_INTERVAL_MS = DUTY_OUTBOX_IDLE_BASE_MS;

export abstract class DutyNotificationPollingBase
  implements OnModuleInit, OnModuleDestroy, OnApplicationShutdown
{
  private unregisterOutbox?: () => void;
  protected readonly logger: Logger;
  protected readonly writeFreeze: OperationalWriteFreezeService;

  protected constructor(
    protected readonly prisma: PrismaService,
    protected readonly sms: ApprovalSmsService,
    loggerContext?: string,
    writeFreeze?: OperationalWriteFreezeService
  ) {
    this.logger = new Logger(loggerContext ?? new.target.name);
    this.writeFreeze = writeFreeze ?? new OperationalWriteFreezeService();
  }

  protected get writeFreezeModules(): readonly OperationalWriteModule[] {
    return [];
  }

  protected isWriteFrozen(): boolean {
    try {
      const modules = this.writeFreezeModules;
      if (modules.length === 0) {
        return typeof this.writeFreeze.isAllFrozen === "function"
          ? this.writeFreeze.isAllFrozen()
          : this.writeFreeze.isFrozen("approval") && this.writeFreeze.isFrozen("payment");
      }
      return typeof this.writeFreeze.isAnyFrozen === "function"
        ? this.writeFreeze.isAnyFrozen(modules)
        : modules.some((module) => this.writeFreeze.isFrozen(module));
    } catch {
      return true;
    }
  }

  protected canStartPolling(): boolean {
    return this.sms.available();
  }

  /**
   * Dynamic per-tick readiness gate for the unified outbox dispatcher.
   * Defaults to `canStartPolling() && !isWriteFrozen()`; subclasses with runtime freeze gates
   * override `writeFreezeModules` (and optionally `canDispatchOutbox`) so frozen rows remain pending.
   */
  protected canDispatchOutbox(): boolean {
    return this.canStartPolling() && !this.isWriteFrozen();
  }

  /**
   * Outbox `noticeKind` keys owned by this service.
   * Registered with the single unified DutyNotificationOutboxDispatcher so idle ticks
   * never scan AuditLog or ApprovalActionLog.
   */
  protected get dutyNoticeKinds(): readonly string[] {
    return [];
  }

  protected abstract runPollingTick(): Promise<void>;

  /**
   * Dispatches claimed outbox intent IDs for a specific `noticeKind`.
   * Subclasses should let transient DB/runtime errors propagate so the unified
   * outbox dispatcher can apply retry backoff instead of prematurely marking dispatched.
   */
  protected dispatchOutboxBatch(
    _kind: string,
    _intentIds: readonly string[]
  ): Promise<void | DutyBatchDispatchResult> {
    void _kind;
    void _intentIds;
    return this.runPollingTick();
  }

  /** Optional low-frequency active-only roster reconciler (e.g. spot/general/expense). */
  protected reconcilePendingDuties?(): Promise<boolean | void>;

  /** Optional digest candidate collector for weekday 09:30 / 14:30 consolidated SMS. */
  protected collectDigestCandidates?(_now: Date): Promise<readonly DutyDigestCandidate[]>;

  onModuleInit() {
    if (!shouldRunBackgroundWorkers() || !this.canStartPolling()) {
      return;
    }
    if (this.unregisterOutbox) return;
    const dispatcher = getDutyNotificationOutboxDispatcher(this.prisma);
    this.unregisterOutbox = dispatcher.register({
      id: this.constructor.name,
      noticeKinds: this.dutyNoticeKinds,
      canDispatch: () => this.canDispatchOutbox(),
      dispatchBatch: (kind, intentIds) => {
        if (this.isWriteFrozen()) {
          return Promise.resolve({ deferredIntentIds: [...intentIds] });
        }
        return this.dispatchOutboxBatch(kind, intentIds);
      },
      ...(this.reconcilePendingDuties
        ? {
            reconcilePending: () => {
              if (this.isWriteFrozen()) return Promise.resolve(false);
              return this.reconcilePendingDuties!();
            }
          }
        : {}),
      ...(this.collectDigestCandidates
        ? {
            collectDigestCandidates: (now: Date) => {
              if (this.isWriteFrozen()) return Promise.resolve([]);
              return this.collectDigestCandidates!(now);
            }
          }
        : {})
    });
  }

  onModuleDestroy() {
    this.unregisterOutbox?.();
    this.unregisterOutbox = undefined;
  }

  onApplicationShutdown() {
    this.onModuleDestroy();
  }

  protected notifyOutboxQueued(kind?: string): void {
    emitLocalWorkerWake(DUTY_NOTIFICATION_OUTBOX_CHANNEL, kind ?? "");
  }

  protected async runAfterCommit(warnMessage: string, work: () => Promise<void>): Promise<void> {
    if (this.isWriteFrozen()) return;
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

  protected override get dutyNoticeKinds(): readonly string[] {
    return [this.noticeKind];
  }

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

  protected resolveManualRemindMatch?(_intent: AuditLog): DutyManualRemindMatch | undefined;

  protected isNoticeIntentFrozen(_intent: AuditLog): boolean {
    void _intent;
    return false;
  }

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

  protected override dispatchOutboxBatch(
    _kind: string,
    intentIds: readonly string[]
  ): Promise<DutyBatchDispatchResult> {
    if (this.isWriteFrozen()) {
      return Promise.resolve({ deferredIntentIds: [...intentIds] });
    }
    const access = this.noticeAccess();
    return dispatchAuditDutyNotices(
      this.prisma,
      this.sms,
      this.noticeKind,
      access.lockDuty,
      access.currentMessage,
      access.prepareAudit,
      intentIds,
      (intent) => this.isNoticeIntentFrozen(intent)
    );
  }

  protected override collectDigestCandidates(): Promise<readonly DutyDigestCandidate[]> {
    if (this.isWriteFrozen()) {
      return Promise.resolve([]);
    }
    const access = this.noticeAccess();
    return collectAuditDutyDigestCandidates(
      this.prisma,
      this.noticeKind,
      access.lockDuty,
      access.currentMessage,
      access.prepareAudit,
      this.resolveManualRemindMatch ? (intent) => this.resolveManualRemindMatch!(intent) : undefined,
      (intent) => this.isNoticeIntentFrozen(intent)
    );
  }

  async afterCommit(): Promise<void> {
    if (this.isWriteFrozen()) return;
    try {
      const access = this.noticeAccess();
      await dispatchAuditDutyNotices(
        this.prisma,
        this.sms,
        this.noticeKind,
        access.lockDuty,
        access.currentMessage,
        access.prepareAudit,
        undefined,
        (intent) => this.isNoticeIntentFrozen(intent)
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
