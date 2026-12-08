import type { PrismaService } from "../database/prisma.service";
import type { ApprovalSmsService } from "./approval-sms.service";
import {
  AuditDutyNotificationServiceBase,
  DUTY_NOTIFICATION_POLL_INTERVAL_MS,
  DutyNotificationPollingBase
} from "./duty-notification-polling.base";

class DummyPollingService extends DutyNotificationPollingBase {
  readonly ticks = jest.fn().mockResolvedValue(undefined);
  private readonly extraReady: () => boolean;

  constructor(
    prisma: PrismaService,
    sms: ApprovalSmsService,
    extraReady: () => boolean = () => true
  ) {
    super(prisma, sms);
    this.extraReady = extraReady;
  }

  protected override canStartPolling(): boolean {
    return super.canStartPolling() && this.extraReady();
  }

  protected runPollingTick(): Promise<void> {
    return this.ticks();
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

describe("DutyNotificationPollingBase", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSkipDb = process.env.SKIP_DATABASE_CONNECT;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    process.env.NODE_ENV = originalNodeEnv;
    if (originalSkipDb === undefined) {
      delete process.env.SKIP_DATABASE_CONNECT;
    } else {
      process.env.SKIP_DATABASE_CONNECT = originalSkipDb;
    }
  });

  it("does not schedule polling when NODE_ENV=test, SKIP_DATABASE_CONNECT=true, or sms is unavailable", () => {
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const prisma = {} as PrismaService;

    process.env.NODE_ENV = "test";
    delete process.env.SKIP_DATABASE_CONNECT;
    const inTest = new DummyPollingService(prisma, sms);
    inTest.onModuleInit();
    expect(inTest.ticks).not.toHaveBeenCalled();

    process.env.NODE_ENV = "production";
    process.env.SKIP_DATABASE_CONNECT = "true";
    const skipDb = new DummyPollingService(prisma, sms);
    skipDb.onModuleInit();
    expect(skipDb.ticks).not.toHaveBeenCalled();

    delete process.env.SKIP_DATABASE_CONNECT;
    (sms.available as jest.Mock).mockReturnValue(false);
    const unavailable = new DummyPollingService(prisma, sms);
    unavailable.onModuleInit();
    expect(unavailable.ticks).not.toHaveBeenCalled();

    (sms.available as jest.Mock).mockReturnValue(true);
    const customBlocked = new DummyPollingService(prisma, sms, () => false);
    customBlocked.onModuleInit();
    expect(customBlocked.ticks).not.toHaveBeenCalled();
  });

  it("runs immediately, polls every 60s with unref(), and clears timer on destroy", () => {
    process.env.NODE_ENV = "production";
    delete process.env.SKIP_DATABASE_CONNECT;

    const unref = jest.fn();
    const realSetInterval = global.setInterval;
    const setIntervalSpy = jest.spyOn(global, "setInterval").mockImplementation(((
      callback: (...args: unknown[]) => void,
      ms?: number
    ) => {
      const handle = realSetInterval(callback, ms);
      return Object.assign(handle, { unref });
    }) as unknown as typeof setInterval);

    try {
      const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
      const service = new DummyPollingService({} as PrismaService, sms);

      service.onModuleInit();
      expect(service.ticks).toHaveBeenCalledTimes(1);
      expect(setIntervalSpy).toHaveBeenCalledWith(
        expect.any(Function),
        DUTY_NOTIFICATION_POLL_INTERVAL_MS
      );
      expect(unref).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(DUTY_NOTIFICATION_POLL_INTERVAL_MS);
      expect(service.ticks).toHaveBeenCalledTimes(2);

      service.onModuleDestroy();
      jest.advanceTimersByTime(DUTY_NOTIFICATION_POLL_INTERVAL_MS * 2);
      expect(service.ticks).toHaveBeenCalledTimes(2);
    } finally {
      setIntervalSpy.mockRestore();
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
});
