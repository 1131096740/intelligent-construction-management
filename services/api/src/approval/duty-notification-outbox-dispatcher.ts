import { Logger } from "@nestjs/common";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  DUTY_NOTIFICATION_OUTBOX_CHANNEL,
  ManagedBackgroundLoop,
  onLocalWorkerWake
} from "../common/background-worker-runtime";
import { subscribeSharedPgChannel } from "../common/pg-notify-listener";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import type { ApprovalSmsDomain } from "./approval-sms-template-routing";
import { nextDutyDigestWindowAt } from "./duty-digest-schedule";

export const DUTY_OUTBOX_IDLE_BASE_MS = 60_000;
export const DUTY_OUTBOX_IDLE_MAX_MS = 300_000;
export const DUTY_OUTBOX_BATCH_SIZE = 50;
export const DUTY_OUTBOX_STALE_LOCK_MS = 5 * 60_000;
export const DUTY_OUTBOX_MAX_ATTEMPTS = 10;
export const DUTY_OUTBOX_RECONCILE_INTERVAL_MS = 5 * 60_000;
export const DUTY_OUTBOX_STARTUP_JITTER_MS = 5_000;

export type DutyManualRemindMatch =
  | {
      readonly kind: "approval_instance";
      readonly approvalInstanceId: string;
      readonly nodeIndex?: number;
    }
  | {
      readonly kind: "independent_review";
      readonly independentId: string;
      readonly alternateIndependentIds?: readonly string[];
      readonly nodeIndex?: number;
    };

export interface DutyDigestCandidate {
  readonly key: string;
  readonly sourceTable: "AuditLog" | "ApprovalActionLog";
  readonly noticeKind: string;
  readonly intentId: string;
  readonly recipientId: string;
  readonly phone: string;
  readonly domain: ApprovalSmsDomain;
  readonly createdAt: Date;
  readonly manualRemindMatch?: DutyManualRemindMatch;
  readonly finalize: (
    outcome: "accepted" | "unknown" | "cancelled",
    meta?: { digestId?: string; reason?: string }
  ) => Promise<void>;
}

export interface DutyBatchDispatchResult {
  readonly deferredIntentIds?: readonly string[];
}

export interface DutyOutboxHandler {
  readonly id: string;
  readonly noticeKinds: readonly string[];
  readonly canDispatch: () => boolean;
  readonly dispatchBatch: (
    kind: string,
    intentIds: readonly string[]
  ) => Promise<void | DutyBatchDispatchResult>;
  readonly reconcilePending?: () => Promise<boolean | void>;
  readonly collectDigestCandidates?: (now: Date) => Promise<readonly DutyDigestCandidate[]>;
}

interface ClaimedOutboxRow {
  id: string;
  noticeKind: string;
  sourceTable: string;
  sourceIntentId: string;
  businessId: string | null;
  attempts: number;
}

export interface DutyOutboxTickStats {
  claimed: number;
  dispatched: number;
  retried: number;
  dead: number;
  reconciled: number;
}

export interface DutyNotificationOutboxDispatcherOptions {
  baseIntervalMs?: number;
  maxIdleIntervalMs?: number;
  reconcileIntervalMs?: number;
  startupJitterMs?: number;
  enablePgListen?: boolean;
  connectionUrl?: string;
  writeFreeze?: OperationalWriteFreezeService;
}

function retryBackoffMs(attempts: number): number {
  return Math.min(30 * 60_000, 30_000 * Math.pow(2, Math.max(0, attempts - 1)));
}

function summarizeError(error: unknown): string {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return `${error.code}:${error.message}`.slice(0, 500);
  }
  if (error instanceof Error) {
    return `${error.name}:${error.message}`.slice(0, 500);
  }
  return "unknown_dispatch_error";
}

/**
 * Single reentrant unified dispatcher for all duty notification services.
 * Replaces 19 independent 60s AuditLog/ApprovalActionLog polling loops with:
 * - 1 indexed DutyNotificationOutbox claim query (`FOR UPDATE SKIP LOCKED`)
 * - Instant event-driven wakeup via PG LISTEN (`jg_duty_notification_outbox`) + in-process EventEmitter
 * - Adaptive idle backoff (60s -> 120s -> 240s -> 300s) with ZERO AuditLog/ApprovalActionLog scans when idle
 * - Low-frequency (5 min) active-only roster reconciliation for the 3 reconciler services
 */
export class DutyNotificationOutboxDispatcher {
  private readonly logger = new Logger(DutyNotificationOutboxDispatcher.name);
  private readonly handlers = new Set<DutyOutboxHandler>();
  private readonly baseIntervalMs: number;
  private readonly maxIdleIntervalMs: number;
  private readonly reconcileIntervalMs: number;
  private readonly startupJitterMs: number;
  private readonly enablePgListen: boolean;
  private readonly connectionUrl?: string;
  private readonly writeFreeze: OperationalWriteFreezeService;

  private loop?: ManagedBackgroundLoop;
  private unsubscribeLocal?: () => void;
  private unsubscribePg?: () => void;
  private lastReconcileAt = 0;
  private lastStaleRecoveryAt = 0;
  private runningOnce = false;

  constructor(
    private readonly prisma: PrismaClient,
    options: DutyNotificationOutboxDispatcherOptions = {}
  ) {
    this.baseIntervalMs = options.baseIntervalMs ?? DUTY_OUTBOX_IDLE_BASE_MS;
    this.maxIdleIntervalMs = options.maxIdleIntervalMs ?? DUTY_OUTBOX_IDLE_MAX_MS;
    this.reconcileIntervalMs = options.reconcileIntervalMs ?? DUTY_OUTBOX_RECONCILE_INTERVAL_MS;
    this.startupJitterMs = options.startupJitterMs ?? DUTY_OUTBOX_STARTUP_JITTER_MS;
    this.enablePgListen = options.enablePgListen ?? true;
    this.connectionUrl = options.connectionUrl;
    this.writeFreeze = options.writeFreeze ?? new OperationalWriteFreezeService();
  }

  private isAllWriteFrozen(): boolean {
    try {
      return this.writeFreeze.isAllFrozen();
    } catch {
      return true;
    }
  }

  register(handler: DutyOutboxHandler): () => void {
    this.handlers.add(handler);
    this.ensureStarted();

    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      this.handlers.delete(handler);
      if (this.handlers.size === 0) {
        void this.stop();
      }
    };
  }

  handlerCount(): number {
    return this.handlers.size;
  }

  isRunning(): boolean {
    return Boolean(this.loop?.isActive());
  }

  wake(): void {
    this.loop?.wake();
  }

  async stop(): Promise<void> {
    this.unsubscribeLocal?.();
    this.unsubscribeLocal = undefined;
    this.unsubscribePg?.();
    this.unsubscribePg = undefined;
    const activeLoop = this.loop;
    this.loop = undefined;
    if (activeLoop) {
      await activeLoop.stop();
    }
  }

  private ensureStarted(): void {
    if (this.loop) return;
    this.unsubscribeLocal = onLocalWorkerWake(DUTY_NOTIFICATION_OUTBOX_CHANNEL, () => {
      this.wake();
    });
    if (this.enablePgListen) {
      this.unsubscribePg = subscribeSharedPgChannel(
        DUTY_NOTIFICATION_OUTBOX_CHANNEL,
        () => {
          this.wake();
        },
        {
          connectionUrl: this.connectionUrl,
          onReconnect: () => {
            this.wake();
          }
        }
      );
    }
    this.loop = new ManagedBackgroundLoop({
      name: "DutyNotificationOutboxDispatcher",
      baseIntervalMs: this.baseIntervalMs,
      maxIdleIntervalMs: this.maxIdleIntervalMs,
      activeIntervalMs: 0,
      backoffFactor: 2,
      initialDelayMs: 0,
      startupJitterMs: this.startupJitterMs,
      tick: async () => {
        const stats = await this.runOnce();
        return stats.claimed >= DUTY_OUTBOX_BATCH_SIZE || stats.reconciled > 0;
      },
      onError: () => {
        this.logger.warn("统一待办短信 Outbox 派发周期暂未完成，稍后将自动重试");
      }
    });
    this.loop.start();
  }

  async runOnce(options: { now?: Date; forceReconcile?: boolean } = {}): Promise<DutyOutboxTickStats> {
    const empty: DutyOutboxTickStats = {
      claimed: 0,
      dispatched: 0,
      retried: 0,
      dead: 0,
      reconciled: 0
    };
    if (this.runningOnce || this.isAllWriteFrozen()) return empty;
    const readyHandlers = [...this.handlers].filter((handler) => {
      try {
        return handler.canDispatch();
      } catch {
        return false;
      }
    });
    if (readyHandlers.length === 0) return empty;

    this.runningOnce = true;
    const now = options.now ?? new Date();
    try {
      let reconciled = 0;
      const shouldReconcile =
        options.forceReconcile === true ||
        (this.lastReconcileAt > 0 && now.getTime() - this.lastReconcileAt >= this.reconcileIntervalMs);
      if (this.lastReconcileAt === 0 && !options.forceReconcile) {
        this.lastReconcileAt = now.getTime();
      }
      if (shouldReconcile) {
        this.lastReconcileAt = now.getTime();
        for (const handler of readyHandlers) {
          if (!handler.reconcilePending) continue;
          try {
            const enqueued = await handler.reconcilePending();
            if (enqueued) reconciled += 1;
          } catch {
            this.logger.warn(`待办短信缺岗巡检暂未完成（${handler.id}），下周期重试`);
          }
        }
      }

      const handlersByKind = new Map<string, DutyOutboxHandler[]>();
      for (const handler of readyHandlers) {
        for (const kind of handler.noticeKinds) {
          const list = handlersByKind.get(kind) ?? [];
          list.push(handler);
          handlersByKind.set(kind, list);
        }
      }
      const readyKinds = [...handlersByKind.keys()];
      if (readyKinds.length === 0) {
        return { ...empty, reconciled };
      }

      const staleNow = options.now ?? new Date();
      if (
        this.lastStaleRecoveryAt === 0 ||
        staleNow.getTime() - this.lastStaleRecoveryAt >= DUTY_OUTBOX_STALE_LOCK_MS
      ) {
        await this.recoverStaleLocks(staleNow);
        this.lastStaleRecoveryAt = staleNow.getTime();
      }

      const claimNow = options.now ?? new Date();
      const claimed = await this.claimDueRows(readyKinds, claimNow);
      if (claimed.length === 0) {
        return { ...empty, reconciled };
      }

      const byKind = new Map<string, ClaimedOutboxRow[]>();
      for (const row of claimed) {
        const list = byKind.get(row.noticeKind) ?? [];
        list.push(row);
        byKind.set(row.noticeKind, list);
      }

      let dispatched = 0;
      let retried = 0;
      let dead = 0;

      for (const [kind, rows] of byKind.entries()) {
        const owners = handlersByKind.get(kind) ?? [];
        const intentIds = [...new Set(rows.map((row) => row.sourceIntentId))];
        try {
          const deferredSet = new Set<string>();
          for (const owner of owners) {
            const outcome = await owner.dispatchBatch(kind, intentIds);
            if (outcome?.deferredIntentIds?.length) {
              for (const deferredId of outcome.deferredIntentIds) {
                deferredSet.add(deferredId);
              }
            }
          }
          const finishNow = options.now ?? new Date();
          const deferredRows = rows.filter((row) => deferredSet.has(row.sourceIntentId));
          const immediateRows = rows.filter((row) => !deferredSet.has(row.sourceIntentId));
          if (immediateRows.length > 0) {
            await this.markDispatched(
              immediateRows.map((row) => row.id),
              finishNow
            );
            dispatched += immediateRows.length;
          }
          if (deferredRows.length > 0) {
            const nextDigestAt = nextDutyDigestWindowAt(finishNow);
            await this.deferRowsToDigest(
              deferredRows.map((row) => row.id),
              nextDigestAt,
              finishNow
            );
          }
        } catch (error) {
          const reason = summarizeError(error);
          const failedAt = options.now ?? new Date();
          for (const row of rows) {
            const isDead = row.attempts >= DUTY_OUTBOX_MAX_ATTEMPTS;
            await this.markFailedAttempt(row, isDead, reason, failedAt);
            if (isDead) dead += 1;
            else retried += 1;
          }
        }
      }

      return {
        claimed: claimed.length,
        dispatched,
        retried,
        dead,
        reconciled
      };
    } finally {
      this.runningOnce = false;
    }
  }

  private async recoverStaleLocks(now: Date): Promise<void> {
    if (this.isAllWriteFrozen()) return;
    if (typeof this.prisma.$executeRaw !== "function") return;
    const staleBefore = new Date(now.getTime() - DUTY_OUTBOX_STALE_LOCK_MS);
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE public."DutyNotificationOutbox"
      SET "status" = CASE
            WHEN "attempts" >= ${DUTY_OUTBOX_MAX_ATTEMPTS} THEN 'dead'
            ELSE 'pending'
          END,
          "lockedAt" = NULL,
          "nextAttemptAt" = CASE
            WHEN "attempts" >= ${DUTY_OUTBOX_MAX_ATTEMPTS} THEN "nextAttemptAt"
            ELSE ${now}
          END,
          "lastError" = CASE
            WHEN "attempts" >= ${DUTY_OUTBOX_MAX_ATTEMPTS}
              THEN COALESCE("lastError", 'stale_lock_max_attempts_exceeded')
            ELSE "lastError"
          END,
          "updatedAt" = ${now}
      WHERE "status" = 'processing'
        AND "lockedAt" < ${staleBefore}
    `);
  }

  private async claimDueRows(
    readyKinds: readonly string[],
    now: Date
  ): Promise<ClaimedOutboxRow[]> {
    if (this.isAllWriteFrozen()) return [];
    if (typeof this.prisma.$queryRaw !== "function" || readyKinds.length === 0) {
      return [];
    }
    return this.prisma.$queryRaw<ClaimedOutboxRow[]>(Prisma.sql`
      WITH due AS (
        SELECT o."id"
        FROM public."DutyNotificationOutbox" o
        WHERE o."status" = 'pending'
          AND o."nextAttemptAt" <= ${now}
          AND o."noticeKind" IN (${Prisma.join(readyKinds)})
        ORDER BY o."nextAttemptAt" ASC, o."id" ASC
        LIMIT ${DUTY_OUTBOX_BATCH_SIZE}
        FOR UPDATE OF o SKIP LOCKED
      )
      UPDATE public."DutyNotificationOutbox" target
      SET "status" = 'processing',
          "lockedAt" = ${now},
          "attempts" = target."attempts" + 1,
          "updatedAt" = ${now}
      FROM due
      WHERE target."id" = due."id"
      RETURNING
        target."id",
        target."noticeKind",
        target."sourceTable",
        target."sourceIntentId",
        target."businessId",
        target."attempts"
    `);
  }

  async collectDigestCandidates(now: Date = new Date()): Promise<DutyDigestCandidate[]> {
    if (this.isAllWriteFrozen()) return [];
    const collected = new Map<string, DutyDigestCandidate>();
    for (const handler of this.handlers) {
      if (!handler.collectDigestCandidates) continue;
      let ready = false;
      try {
        ready = handler.canDispatch();
      } catch {
        ready = false;
      }
      if (!ready) continue;
      try {
        const items = await handler.collectDigestCandidates(now);
        for (const item of items) {
          if (!collected.has(item.key)) {
            collected.set(item.key, item);
          }
        }
      } catch {
        this.logger.warn(`定时汇总候选采集暂未完成（${handler.id}），已跳过本服务`);
      }
    }
    return [...collected.values()];
  }

  private async deferRowsToDigest(
    outboxIds: readonly string[],
    nextDigestAt: Date,
    now: Date
  ): Promise<void> {
    if (typeof this.prisma.$executeRaw !== "function" || outboxIds.length === 0) return;
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE public."DutyNotificationOutbox"
      SET "status" = 'pending',
          "lockedAt" = NULL,
          "attempts" = GREATEST(0, "attempts" - 1),
          "nextAttemptAt" = ${nextDigestAt},
          "lastError" = NULL,
          "updatedAt" = ${now}
      WHERE "id" IN (${Prisma.join(outboxIds)})
        AND "status" = 'processing'
    `);
  }

  private async markDispatched(outboxIds: readonly string[], now: Date): Promise<void> {
    if (typeof this.prisma.$executeRaw !== "function" || outboxIds.length === 0) return;
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE public."DutyNotificationOutbox"
      SET "status" = 'dispatched',
          "dispatchedAt" = COALESCE("dispatchedAt", ${now}),
          "lockedAt" = NULL,
          "lastError" = NULL,
          "updatedAt" = ${now}
      WHERE "id" IN (${Prisma.join(outboxIds)})
        AND "status" <> 'dispatched'
    `);
  }

  private async markFailedAttempt(
    row: ClaimedOutboxRow,
    isDead: boolean,
    errorMessage: string,
    now: Date
  ): Promise<void> {
    if (typeof this.prisma.$executeRaw !== "function") return;
    const nextAttemptAt = new Date(now.getTime() + retryBackoffMs(row.attempts));
    const nextStatus = isDead ? "dead" : "pending";
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE public."DutyNotificationOutbox"
      SET "status" = ${nextStatus},
          "lockedAt" = NULL,
          "nextAttemptAt" = ${nextAttemptAt},
          "lastError" = ${errorMessage},
          "updatedAt" = ${now}
      WHERE "id" = ${row.id}
        AND "status" = 'processing'
    `);
  }
}

const dispatchersByPrisma = new WeakMap<object, DutyNotificationOutboxDispatcher>();

export function getDutyNotificationOutboxDispatcher(
  prisma: PrismaClient,
  options?: DutyNotificationOutboxDispatcherOptions
): DutyNotificationOutboxDispatcher {
  const key = prisma as unknown as object;
  let dispatcher = dispatchersByPrisma.get(key);
  if (!dispatcher) {
    dispatcher = new DutyNotificationOutboxDispatcher(prisma, options);
    dispatchersByPrisma.set(key, dispatcher);
  }
  return dispatcher;
}

export function resetDutyNotificationOutboxDispatcherForTest(prisma: PrismaClient): Promise<void> {
  const key = prisma as unknown as object;
  const dispatcher = dispatchersByPrisma.get(key);
  dispatchersByPrisma.delete(key);
  return dispatcher ? dispatcher.stop() : Promise.resolve();
}
