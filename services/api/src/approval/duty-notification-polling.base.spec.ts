import type { PrismaService } from "../database/prisma.service";
import type { ApprovalSmsService } from "./approval-sms.service";
import {
  getDutyNotificationOutboxDispatcher,
  resetDutyNotificationOutboxDispatcherForTest
} from "./duty-notification-outbox-dispatcher";
import {
  AuditDutyNotificationServiceBase,
  DutyNotificationPollingBase
} from "./duty-notification-polling.base";

class DummyPollingService extends DutyNotificationPollingBase {
  readonly ticks = jest.fn().mockResolvedValue(undefined);
  readonly batchCalls = jest.fn().mockResolvedValue(undefined);
  private readonly extraReady: () => boolean;
  private readonly dispatchReady: () => boolean;
  private readonly kinds: readonly string[];

  constructor(
    prisma: PrismaService,
    sms: ApprovalSmsService,
    extraReady: () => boolean = () => true,
    kinds: readonly string[] = ["dummy_polling_notice"],
    dispatchReady: () => boolean = () => true
  ) {
    super(prisma, sms);
    this.extraReady = extraReady;
    this.kinds = kinds;
    this.dispatchReady = dispatchReady;
  }

  protected override get dutyNoticeKinds(): readonly string[] {
    return this.kinds;
  }

  protected override canStartPolling(): boolean {
    return super.canStartPolling() && this.extraReady();
  }

  protected override canDispatchOutbox(): boolean {
    return super.canDispatchOutbox() && this.dispatchReady();
  }

  protected runPollingTick(): Promise<void> {
    return this.ticks();
  }

  protected override dispatchOutboxBatch(kind: string, intentIds: readonly string[]): Promise<void> {
    return this.batchCalls(kind, intentIds);
  }
}

class DummyAuditDutyService extends AuditDutyNotificationServiceBase {
  protected readonly noticeKind = "dummy_duty_notice";
  protected readonly afterCommitWarnMessage = "测试通知暂未完成，保留记录以供核对";
  readonly warnSpy = jest.fn();

  constructor(prisma: PrismaService, sms: ApprovalSmsService) {
    super(prisma, sms);
    jest.spyOn(this.logger, "warn").mockImplementation(this.warnSpy);
  }

  protected async lockNoticeDuty() {
    // no-op for unit test
  }

  protected async buildNoticeMessage() {
    return null;
  }
}

describe("DutyNotificationPollingBase (unified DutyNotificationOutbox)", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSkipDb = process.env.SKIP_DATABASE_CONNECT;
  const originalWorkersEnabled = process.env.BACKGROUND_WORKERS_ENABLED;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    process.env.NODE_ENV = originalNodeEnv;
    if (originalSkipDb === undefined) delete process.env.SKIP_DATABASE_CONNECT;
    else process.env.SKIP_DATABASE_CONNECT = originalSkipDb;
    if (originalWorkersEnabled === undefined) delete process.env.BACKGROUND_WORKERS_ENABLED;
    else process.env.BACKGROUND_WORKERS_ENABLED = originalWorkersEnabled;
  });

  it("does not register or start timers when NODE_ENV=test, SKIP_DATABASE_CONNECT=true, BACKGROUND_WORKERS_ENABLED=false, or sms is unavailable", async () => {
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(0)
    } as unknown as PrismaService;
    const setIntervalSpy = jest.spyOn(global, "setInterval");

    try {
      process.env.NODE_ENV = "test";
      delete process.env.SKIP_DATABASE_CONNECT;
      delete process.env.BACKGROUND_WORKERS_ENABLED;
      const inTest = new DummyPollingService(prisma, sms);
      inTest.onModuleInit();
      expect(getDutyNotificationOutboxDispatcher(prisma).handlerCount()).toBe(0);

      process.env.NODE_ENV = "production";
      process.env.SKIP_DATABASE_CONNECT = "true";
      const skipDb = new DummyPollingService(prisma, sms);
      skipDb.onModuleInit();
      expect(getDutyNotificationOutboxDispatcher(prisma).handlerCount()).toBe(0);

      delete process.env.SKIP_DATABASE_CONNECT;
      process.env.BACKGROUND_WORKERS_ENABLED = "false";
      const workersDisabled = new DummyPollingService(prisma, sms);
      workersDisabled.onModuleInit();
      expect(getDutyNotificationOutboxDispatcher(prisma).handlerCount()).toBe(0);

      delete process.env.BACKGROUND_WORKERS_ENABLED;
      (sms.available as jest.Mock).mockReturnValue(false);
      const unavailable = new DummyPollingService(prisma, sms);
      unavailable.onModuleInit();
      expect(getDutyNotificationOutboxDispatcher(prisma).handlerCount()).toBe(0);

      (sms.available as jest.Mock).mockReturnValue(true);
      const customBlocked = new DummyPollingService(prisma, sms, () => false);
      customBlocked.onModuleInit();
      expect(getDutyNotificationOutboxDispatcher(prisma).handlerCount()).toBe(0);

      expect(setIntervalSpy).not.toHaveBeenCalled();
    } finally {
      setIntervalSpy.mockRestore();
      await resetDutyNotificationOutboxDispatcherForTest(prisma);
    }
  });

  it("merges multiple subclasses onto ONE unified DutyNotificationOutboxDispatcher without per-service setInterval and cleans up on destroy", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.SKIP_DATABASE_CONNECT;
    delete process.env.BACKGROUND_WORKERS_ENABLED;

    const setIntervalSpy = jest.spyOn(global, "setInterval");
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(0)
    } as unknown as PrismaService;
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const serviceA = new DummyPollingService(prisma, sms, () => true, ["kind_a"]);
    const serviceB = new DummyPollingService(prisma, sms, () => true, ["kind_b"]);

    try {
      serviceA.onModuleInit();
      serviceB.onModuleInit();
      const dispatcher = getDutyNotificationOutboxDispatcher(prisma);
      expect(dispatcher.handlerCount()).toBe(2);
      expect(dispatcher.isRunning()).toBe(true);
      // Zero legacy per-service setInterval timers!
      expect(setIntervalSpy).not.toHaveBeenCalled();

      serviceA.onModuleDestroy();
      expect(dispatcher.handlerCount()).toBe(1);
      expect(dispatcher.isRunning()).toBe(true);

      serviceB.onModuleDestroy();
      expect(dispatcher.handlerCount()).toBe(0);
      expect(dispatcher.isRunning()).toBe(false);
    } finally {
      serviceA.onModuleDestroy();
      serviceB.onModuleDestroy();
      setIntervalSpy.mockRestore();
      await resetDutyNotificationOutboxDispatcherForTest(prisma);
    }
  });

  it("catches dispatch errors in AuditDutyNotificationServiceBase.afterCommit and logs warning", async () => {
    const prisma = {
      $queryRaw: jest.fn().mockRejectedValue(new Error("db offline"))
    } as unknown as PrismaService;
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const service = new DummyAuditDutyService(prisma, sms);

    await expect(service.afterCommit()).resolves.toBeUndefined();
    expect(service.warnSpy).toHaveBeenCalledWith("测试通知暂未完成，保留记录以供核对");
  });

  it("defers claiming outbox rows while canDispatchOutbox() is dynamically frozen and resumes once unfrozen", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.SKIP_DATABASE_CONNECT;
    delete process.env.BACKGROUND_WORKERS_ENABLED;

    let frozen = true;
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "action:intent-1",
          noticeKind: "payment_approval_notice",
          sourceTable: "ApprovalActionLog",
          sourceIntentId: "intent-1",
          businessId: "round-1",
          attempts: 1
        }
      ]),
      $executeRaw: jest.fn().mockResolvedValue(1)
    } as unknown as PrismaService;
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const service = new DummyPollingService(
      prisma,
      sms,
      () => true,
      ["payment_approval_notice"],
      () => !frozen
    );

    try {
      service.onModuleInit();
      const dispatcher = getDutyNotificationOutboxDispatcher(prisma);
      expect(dispatcher.handlerCount()).toBe(1);

      const frozenStats = await dispatcher.runOnce();
      expect(frozenStats.claimed).toBe(0);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();

      frozen = false;
      const resumedStats = await dispatcher.runOnce();
      expect(resumedStats.dispatched).toBe(1);
      expect(service.batchCalls).toHaveBeenCalledWith("payment_approval_notice", ["intent-1"]);
    } finally {
      service.onModuleDestroy();
      await resetDutyNotificationOutboxDispatcherForTest(prisma);
    }
  });
});
