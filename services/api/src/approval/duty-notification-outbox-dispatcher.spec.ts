import type { PrismaClient } from "@prisma/client";
import {
  DUTY_NOTIFICATION_OUTBOX_CHANNEL,
  emitLocalWorkerWake
} from "../common/background-worker-runtime";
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
  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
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
});
