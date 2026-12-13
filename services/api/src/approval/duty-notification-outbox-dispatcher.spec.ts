import type { PrismaClient } from "@prisma/client";
import {
  DUTY_NOTIFICATION_OUTBOX_CHANNEL,
  emitLocalWorkerWake,
  onLocalWorkerWake
} from "../common/background-worker-runtime";
import {
  auditDutyNoticeId,
  auditDutyNoticeStatus,
  DUTY_SMS_RETRY_LIMIT_EXCEEDED_MESSAGE,
  MAX_DUTY_SMS_RETRIES,
  retryFailedAuditDutyNotice
} from "./audit-duty-notification-delivery";
import {
  DUTY_OUTBOX_MAX_ATTEMPTS,
  DutyNotificationOutboxDispatcher,
  getDutyNotificationOutboxDispatcher,
  resetDutyNotificationOutboxDispatcherForTest
} from "./duty-notification-outbox-dispatcher";

function makeMockPrisma(claimedRows: Array<Record<string, unknown>> = []) {
  const executedSql: Array<{ sql: string; values: unknown[] }> = [];
  const queriedSql: Array<{ sql: string; values: unknown[] }> = [];
  let queue = [...claimedRows];
  const prisma = {
    $queryRaw: jest.fn(async (query: { strings?: string[]; values?: unknown[] }) => {
      const sql = query.strings?.join(" ") ?? "";
      queriedSql.push({ sql, values: query.values ?? [] });
      if (sql.includes("DutyNotificationOutbox")) {
        const batch = queue;
        queue = [];
        return batch;
      }
      return [];
    }),
    $executeRaw: jest.fn(async (query: { strings?: string[]; values?: unknown[] }) => {
      const sql = query.strings?.join(" ") ?? "";
      executedSql.push({ sql, values: query.values ?? [] });
      return 1;
    })
  };
  return {
    prisma: prisma as unknown as PrismaClient,
    mock: prisma,
    executedSql,
    queriedSql,
    pushRows(rows: Array<Record<string, unknown>>) {
      queue.push(...rows);
    }
  };
}

describe("DutyNotificationOutboxDispatcher", () => {
  const originalFreezeMode = process.env.OPERATIONAL_WRITE_FREEZE_MODE;
  const originalFreezeModules = process.env.OPERATIONAL_WRITE_FREEZE_MODULES;

  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    if (originalFreezeMode === undefined) delete process.env.OPERATIONAL_WRITE_FREEZE_MODE;
    else process.env.OPERATIONAL_WRITE_FREEZE_MODE = originalFreezeMode;
    if (originalFreezeModules === undefined) delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;
    else process.env.OPERATIONAL_WRITE_FREEZE_MODULES = originalFreezeModules;
  });

  it("executes zero AuditLog/ApprovalActionLog queries and zero handler calls when outbox is idle", async () => {
    const { prisma, queriedSql } = makeMockPrisma([]);
    const dispatcher = new DutyNotificationOutboxDispatcher(prisma, {
      enablePgListen: false,
      startupJitterMs: 0
    });
    const handlerA = {
      id: "ServiceA",
      noticeKinds: ["kind_a"],
      canDispatch: () => true,
      dispatchBatch: jest.fn().mockResolvedValue(undefined)
    };
    const handlerB = {
      id: "ServiceB",
      noticeKinds: ["kind_b"],
      canDispatch: () => true,
      dispatchBatch: jest.fn().mockResolvedValue(undefined)
    };

    const offA = dispatcher.register(handlerA);
    const offB = dispatcher.register(handlerB);
    try {
      const stats = await dispatcher.runOnce({ now: new Date("2026-12-10T01:00:00.000Z") });
      expect(stats).toEqual({ claimed: 0, dispatched: 0, retried: 0, dead: 0, reconciled: 0 });
      expect(handlerA.dispatchBatch).not.toHaveBeenCalled();
      expect(handlerB.dispatchBatch).not.toHaveBeenCalled();
      // Only DutyNotificationOutbox is queried; zero AuditLog / ApprovalActionLog scans!
      expect(queriedSql).toHaveLength(1);
      expect(queriedSql[0].sql).toContain("DutyNotificationOutbox");
      expect(queriedSql[0].sql).toContain("FOR UPDATE OF o SKIP LOCKED");
      expect(queriedSql[0].sql).not.toContain('"AuditLog"');
      expect(queriedSql[0].sql).not.toContain('"ApprovalActionLog"');
    } finally {
      offA();
      offB();
      await dispatcher.stop();
    }
  });

  it("performs zero DB queries when all registered handlers report canDispatch=false (SMS unavailable)", async () => {
    const { prisma, mock } = makeMockPrisma([]);
    const dispatcher = new DutyNotificationOutboxDispatcher(prisma, {
      enablePgListen: false,
      startupJitterMs: 0
    });
    const off = dispatcher.register({
      id: "DisabledService",
      noticeKinds: ["kind_disabled"],
      canDispatch: () => false,
      dispatchBatch: jest.fn()
    });
    try {
      const stats = await dispatcher.runOnce();
      expect(stats.claimed).toBe(0);
      expect(mock.$queryRaw).not.toHaveBeenCalled();
      expect(mock.$executeRaw).not.toHaveBeenCalled();
    } finally {
      off();
      await dispatcher.stop();
    }
  });

  it("routes claimed outbox rows to only matching handlers by intentId and marks dispatched", async () => {
    const { prisma, executedSql } = makeMockPrisma([
      {
        id: "audit:i-1",
        noticeKind: "contract_v2_inside_duty_notification",
        sourceTable: "AuditLog",
        sourceIntentId: "i-1",
        businessId: "round-1",
        attempts: 1
      },
      {
        id: "audit:i-2",
        noticeKind: "contract_v2_inside_duty_notification",
        sourceTable: "AuditLog",
        sourceIntentId: "i-2",
        businessId: "round-2",
        attempts: 1
      }
    ]);
    const dispatcher = new DutyNotificationOutboxDispatcher(prisma, {
      enablePgListen: false,
      startupJitterMs: 0
    });
    const contractHandler = {
      id: "ContractDutyNotificationService",
      noticeKinds: ["contract_v2_inside_duty_notification"],
      canDispatch: () => true,
      dispatchBatch: jest.fn().mockResolvedValue(undefined)
    };
    const paymentHandler = {
      id: "PaymentApprovalNotificationService",
      noticeKinds: ["payment_approval_duty_notification"],
      canDispatch: () => true,
      dispatchBatch: jest.fn().mockResolvedValue(undefined)
    };

    const offContract = dispatcher.register(contractHandler);
    const offPayment = dispatcher.register(paymentHandler);
    try {
      const stats = await dispatcher.runOnce({ now: new Date("2026-12-10T02:00:00.000Z") });
      expect(stats).toEqual({ claimed: 2, dispatched: 2, retried: 0, dead: 0, reconciled: 0 });
      expect(contractHandler.dispatchBatch).toHaveBeenCalledTimes(1);
      expect(contractHandler.dispatchBatch).toHaveBeenCalledWith(
        "contract_v2_inside_duty_notification",
        ["i-1", "i-2"]
      );
      expect(paymentHandler.dispatchBatch).not.toHaveBeenCalled();
      expect(executedSql.some((entry) => entry.sql.includes("SET \"status\" = 'dispatched'"))).toBe(true);
    } finally {
      offContract();
      offPayment();
      await dispatcher.stop();
    }
  });

  it("schedules exponential retry backoff on transient handler errors and transitions to dead at max attempts", async () => {
    const { prisma, executedSql } = makeMockPrisma([
      {
        id: "audit:retry-1",
        noticeKind: "kind_flaky",
        sourceTable: "AuditLog",
        sourceIntentId: "retry-1",
        businessId: "b-1",
        attempts: 2
      },
      {
        id: "audit:dead-1",
        noticeKind: "kind_flaky",
        sourceTable: "AuditLog",
        sourceIntentId: "dead-1",
        businessId: "b-2",
        attempts: DUTY_OUTBOX_MAX_ATTEMPTS
      }
    ]);
    const dispatcher = new DutyNotificationOutboxDispatcher(prisma, {
      enablePgListen: false,
      startupJitterMs: 0
    });
    const off = dispatcher.register({
      id: "FlakyService",
      noticeKinds: ["kind_flaky"],
      canDispatch: () => true,
      dispatchBatch: jest.fn().mockRejectedValue(new Error("transient db timeout"))
    });

    try {
      const now = new Date("2026-12-10T03:00:00.000Z");
      const stats = await dispatcher.runOnce({ now });
      expect(stats).toEqual({ claimed: 2, dispatched: 0, retried: 1, dead: 1, reconciled: 0 });
      const retryUpdate = executedSql.find((entry) => entry.values.includes("audit:retry-1"));
      const deadUpdate = executedSql.find((entry) => entry.values.includes("audit:dead-1"));
      expect(retryUpdate?.values).toContain("pending");
      expect(deadUpdate?.values).toContain("dead");
      const retryNextAttempt = retryUpdate?.values.find((v): v is Date => v instanceof Date);
      expect(retryNextAttempt!.getTime()).toBeGreaterThan(now.getTime());
    } finally {
      off();
      await dispatcher.stop();
    }
  });

  it("wakes immediately on local outbox event without waiting for idle backoff and stops cleanly when last handler unregisters", async () => {
    jest.useFakeTimers();
    const { prisma, pushRows } = makeMockPrisma([]);
    const dispatcher = getDutyNotificationOutboxDispatcher(prisma, {
      enablePgListen: false,
      baseIntervalMs: 60_000,
      maxIdleIntervalMs: 300_000,
      startupJitterMs: 0
    });
    const dispatchBatch = jest.fn().mockResolvedValue(undefined);
    const off1 = dispatcher.register({
      id: "Handler1",
      noticeKinds: ["kind_wake"],
      canDispatch: () => true,
      dispatchBatch
    });
    const off2 = dispatcher.register({
      id: "Handler2",
      noticeKinds: ["kind_other"],
      canDispatch: () => true,
      dispatchBatch: jest.fn()
    });

    try {
      // Initial tick runs and sees empty queue
      await jest.advanceTimersByTimeAsync(0);
      expect(dispatchBatch).toHaveBeenCalledTimes(0);

      // Enqueue new work and fire wakeup event -> dispatched immediately without waiting 60s
      pushRows([
        {
          id: "audit:wake-1",
          noticeKind: "kind_wake",
          sourceTable: "AuditLog",
          sourceIntentId: "wake-1",
          businessId: "b-wake",
          attempts: 1
        }
      ]);
      emitLocalWorkerWake(DUTY_NOTIFICATION_OUTBOX_CHANNEL, "kind_wake");
      await jest.advanceTimersByTimeAsync(0);
      expect(dispatchBatch).toHaveBeenCalledTimes(1);
      expect(dispatchBatch).toHaveBeenCalledWith("kind_wake", ["wake-1"]);

      // Unregistering 1 of 2 keeps dispatcher active; unregistering 2nd stops it cleanly
      off1();
      expect(dispatcher.isRunning()).toBe(true);
      off2();
      expect(dispatcher.isRunning()).toBe(false);
    } finally {
      off1();
      off2();
      await resetDutyNotificationOutboxDispatcherForTest(prisma);
    }
  });

  it("dead-letters poison-pill stale locks at max attempts and retries stale recovery on transient error", async () => {
    const { prisma, mock, executedSql } = makeMockPrisma([]);
    const dispatcher = new DutyNotificationOutboxDispatcher(prisma, {
      enablePgListen: false,
      startupJitterMs: 0
    });
    const off = dispatcher.register({
      id: "StaleHandler",
      noticeKinds: ["kind_stale"],
      canDispatch: () => true,
      dispatchBatch: jest.fn().mockResolvedValue(undefined)
    });

    try {
      // Simulate transient DB error during first stale recovery -> lastStaleRecoveryAt must NOT advance
      mock.$executeRaw.mockRejectedValueOnce(new Error("transient stale-lock error"));
      await expect(dispatcher.runOnce({ now: new Date("2026-12-10T04:00:00.000Z") })).rejects.toThrow(
        "transient stale-lock error"
      );

      // Next tick 1 second later must STILL run stale recovery and include max-attempts -> 'dead' SQL
      await dispatcher.runOnce({ now: new Date("2026-12-10T04:00:01.000Z") });
      const staleSql = executedSql.find((entry) => entry.sql.includes("stale_lock_max_attempts_exceeded"));
      expect(staleSql).toBeDefined();
      expect(staleSql!.sql).toContain("THEN 'dead'");
      expect(staleSql!.values).toContain(DUTY_OUTBOX_MAX_ATTEMPTS);
    } finally {
      off();
      await dispatcher.stop();
    }
  });

  it("captures fresh claim timestamp after reconcilePending so newly reconciled rows are claimed on the same pass", async () => {
    const { prisma, queriedSql } = makeMockPrisma([]);
    const dispatcher = new DutyNotificationOutboxDispatcher(prisma, {
      enablePgListen: false,
      startupJitterMs: 0
    });
    let afterReconcileMs = 0;
    const off = dispatcher.register({
      id: "ReconcileClockHandler",
      noticeKinds: ["kind_reconcile"],
      canDispatch: () => true,
      dispatchBatch: jest.fn().mockResolvedValue(undefined),
      reconcilePending: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        afterReconcileMs = Date.now();
        return true;
      }
    });

    try {
      await dispatcher.runOnce({ forceReconcile: true });
      const claimQuery = queriedSql.find((entry) => entry.sql.includes("FOR UPDATE OF o SKIP LOCKED"));
      const claimNow = claimQuery?.values.find((v): v is Date => v instanceof Date);
      expect(claimNow).toBeInstanceOf(Date);
      expect(claimNow!.getTime()).toBeGreaterThanOrEqual(afterReconcileMs);
    } finally {
      off();
      await dispatcher.stop();
    }
  });

  it("emits retry wakeup ONLY after retryFailedAuditDutyNotice commits and never on rollback", async () => {
    const kind = "unit_retry_wake_kind";
    const attemptId = "attempt-failed-1";
    const wakes: string[] = [];
    const offWake = onLocalWorkerWake(DUTY_NOTIFICATION_OUTBOX_CHANNEL, (payload) => {
      wakes.push(payload);
    });

    try {
      const makeAccess = (commitBehavior: "commit" | "rollback") => {
        const tx = {
          $queryRaw: jest.fn().mockResolvedValue([
            {
              id: attemptId,
              businessType: kind,
              businessId: "biz-1",
              action: "queued",
              metadata: { recipientId: "user-1" }
            }
          ]),
          auditLog: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: auditDutyNoticeId(kind, attemptId, "terminal"),
                action: "failed"
              }
            ]),
            createMany: jest.fn().mockResolvedValue({ count: 1 })
          }
        };
        return {
          prisma: {
            $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => {
              const res = await fn(tx);
              // Must NOT have woken yet while inside transaction before commit resolves!
              expect(wakes).toEqual([]);
              if (commitBehavior === "rollback") {
                throw new Error("serialization rollback");
              }
              return res;
            })
          } as unknown as PrismaClient,
          sms: { available: () => true } as never,
          kind,
          lockDuty: jest.fn().mockResolvedValue(undefined),
          currentMessage: jest.fn().mockResolvedValue({ phone: "13800000000" })
        };
      };

      await expect(
        retryFailedAuditDutyNotice(makeAccess("rollback") as never, "biz-1", "user-1", attemptId)
      ).rejects.toThrow("serialization rollback");
      expect(wakes).toEqual([]);

      const committed = await retryFailedAuditDutyNotice(
        makeAccess("commit") as never,
        "biz-1",
        "user-1",
        attemptId
      );
      expect(committed.enqueued).toBe(true);
      expect(wakes).toEqual([kind]);
    } finally {
      offWake();
    }
  });

  it("caps audit duty SMS retries at 3 along retryOf chain and keeps earlier idempotent replay", async () => {
    const kind = "unit_retry_limit_kind";
    const rows = new Map<string, {
      id: string;
      businessType: string;
      businessId: string;
      action: string;
      actorUserId?: string;
      createdAt: Date;
      metadata: Record<string, unknown>;
    }>();
    rows.set("attempt-0", {
      id: "attempt-0",
      businessType: kind,
      businessId: "biz-limit",
      action: "queued",
      actorUserId: "user-1",
      createdAt: new Date("2026-12-13T00:00:00Z"),
      metadata: { recipientId: "user-1" }
    });
    rows.set(auditDutyNoticeId(kind, "attempt-0", "terminal"), {
      id: auditDutyNoticeId(kind, "attempt-0", "terminal"),
      businessType: kind,
      businessId: "biz-limit",
      action: "failed",
      createdAt: new Date("2026-12-13T00:00:01Z"),
      metadata: {}
    });

    const tx = {
      $queryRaw: jest.fn().mockImplementation(async () => {
        const queued = [...rows.values()].filter(row => row.action === "queued" && row.businessType === kind);
        return queued
          .filter(row => !queued.some(child => child.metadata.retryOf === row.id))
          .slice(-1);
      }),
      auditLog: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null),
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.flatMap(id => (rows.has(id) ? [rows.get(id)!] : []))),
        createMany: jest.fn(async ({ data }: { data: Array<NonNullable<ReturnType<typeof rows.get>>> }) => {
          let count = 0;
          for (const item of data) {
            if (!rows.has(item.id)) {
              rows.set(item.id, { ...item, createdAt: new Date(Date.now() + rows.size) });
              count++;
            }
          }
          return { count };
        })
      }
    };
    const access = {
      prisma: { $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)) } as unknown as PrismaClient,
      sms: { available: () => true } as never,
      kind,
      lockDuty: jest.fn().mockResolvedValue(undefined),
      currentMessage: jest.fn().mockResolvedValue({ phone: "13800000000" })
    };

    let currentAttemptId = "attempt-0";
    for (let i = 1; i <= MAX_DUTY_SMS_RETRIES; i++) {
      const retried = await retryFailedAuditDutyNotice(access as never, "biz-limit", "user-1", currentAttemptId);
      expect(retried.enqueued).toBe(true);
      currentAttemptId = retried.status.attemptId;
      rows.set(auditDutyNoticeId(kind, currentAttemptId, "terminal"), {
        id: auditDutyNoticeId(kind, currentAttemptId, "terminal"),
        businessType: kind,
        businessId: "biz-limit",
        action: "failed",
        createdAt: new Date(Date.now() + 100 + i),
        metadata: {}
      });
    }

    const cappedStatus = await auditDutyNoticeStatus(access as never, "biz-limit", "user-1");
    expect(cappedStatus).toMatchObject({ attemptId: currentAttemptId, status: "failed", canRetry: false });

    // Replaying an earlier retry request still returns the latest notice without creating a 4th retry.
    const replay = await retryFailedAuditDutyNotice(access as never, "biz-limit", "user-1", "attempt-0");
    expect(replay).toMatchObject({ enqueued: false, status: { attemptId: currentAttemptId, status: "failed", canRetry: false } });

    await expect(
      retryFailedAuditDutyNotice(access as never, "biz-limit", "user-1", currentAttemptId)
    ).rejects.toThrow(DUTY_SMS_RETRY_LIMIT_EXCEEDED_MESSAGE);
  });

  it("performs zero DutyNotificationOutbox DB writes or reads across runOnce, recoverStaleLocks, claimDueRows, and collectDigestCandidates when OPERATIONAL_WRITE_FREEZE_MODE=all", async () => {
    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "all";
    delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;

    const { prisma, mock } = makeMockPrisma([
      {
        id: "audit:frozen-1",
        noticeKind: "kind_frozen",
        sourceTable: "AuditLog",
        sourceIntentId: "frozen-1",
        businessId: "b-frozen",
        attempts: 1
      }
    ]);
    const dispatcher = new DutyNotificationOutboxDispatcher(prisma, {
      enablePgListen: false,
      startupJitterMs: 0
    });
    const handler = {
      id: "UnfrozenStubHandler",
      noticeKinds: ["kind_frozen"],
      canDispatch: jest.fn(() => true),
      dispatchBatch: jest.fn(),
      reconcilePending: jest.fn(),
      collectDigestCandidates: jest.fn()
    };
    const off = dispatcher.register(handler);
    try {
      const stats = await dispatcher.runOnce({ forceReconcile: true });
      expect(stats).toEqual({ claimed: 0, dispatched: 0, retried: 0, dead: 0, reconciled: 0 });
      expect(await dispatcher.collectDigestCandidates()).toEqual([]);

      const internal = dispatcher as unknown as {
        recoverStaleLocks: (now: Date) => Promise<void>;
        claimDueRows: (readyKinds: readonly string[], now: Date) => Promise<unknown[]>;
      };
      await internal.recoverStaleLocks(new Date());
      expect(await internal.claimDueRows(["kind_frozen"], new Date())).toEqual([]);

      expect(mock.$queryRaw).not.toHaveBeenCalled();
      expect(mock.$executeRaw).not.toHaveBeenCalled();
      expect(handler.dispatchBatch).not.toHaveBeenCalled();
      expect(handler.reconcilePending).not.toHaveBeenCalled();
      expect(handler.collectDigestCandidates).not.toHaveBeenCalled();
    } finally {
      off();
      await dispatcher.stop();
    }
  });
});
