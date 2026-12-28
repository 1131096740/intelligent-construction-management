import type { AuditLog } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import type { ApprovalProgressService } from "./approval-progress.service";
import type { ApprovalSmsService, SmsOutcome } from "./approval-sms.service";
import type { IndependentApprovalProgressService } from "./independent-approval-progress.service";
import {
  highestReachedOverdueTier,
  isAtOrAfterSendWindow,
  msUntilNextOverdueSendWindow,
  OVERDUE_DAILY_DIGEST_KIND,
  OVERDUE_SWEEP_BASE_INTERVAL_MS,
  OVERDUE_TIER_CONSUMED_KIND,
  OverdueDutySmsService,
  parseOverdueSendWindow,
  parseOverdueThresholdsHours,
  shanghaiClock,
  type OverdueDutyCandidate
} from "./overdue-duty-sms.service";

function createHarness(options: {
  approvalCandidates?: OverdueDutyCandidate[];
  independentCandidates?: OverdueDutyCandidate[];
  users?: Record<string, { isActive: boolean; phone: string }>;
  outcome?: SmsOutcome | ((phone: string, callIndex: number) => SmsOutcome);
}) {
  const auditLogs: AuditLog[] = [];
  const sentPhones: string[] = [];
  let calls = 0;
  const users = options.users ?? {
    "u-1": { isActive: true, phone: "13800000001" },
    "u-2": { isActive: true, phone: "13800000002" },
    "u-inactive": { isActive: false, phone: "13800000003" }
  };

  const prisma: Record<string, unknown> = {
    $executeRaw: jest.fn(async () => 0),
    $transaction: jest.fn(async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(prisma)),
    auditLog: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        auditLogs.filter(row => where.id.in.includes(row.id))
      ),
      findFirst: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        auditLogs.find(row => where.id.in.includes(row.id)) ?? null
      ),
      createMany: jest.fn(async ({ data, skipDuplicates }: { data: Array<Record<string, unknown>>; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const item of data) {
          if (skipDuplicates && auditLogs.some(row => row.id === item.id)) continue;
          auditLogs.push({
            id: String(item.id),
            action: String(item.action),
            businessType: String(item.businessType),
            businessId: item.businessId ? String(item.businessId) : null,
            actorUserId: item.actorUserId ? String(item.actorUserId) : null,
            ipAddress: null,
            userAgent: null,
            metadata: (item.metadata ?? null) as AuditLog["metadata"],
            createdAt: new Date()
          });
          count++;
        }
        return { count };
      })
    },
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => users[where.id] ?? null)
    },
    signedContractSettlement: {
      findMany: jest.fn(async () => [])
    }
  };

  const sms = {
    available: jest.fn(() => true),
    sendOverdue: jest.fn(async (phone: string): Promise<SmsOutcome> => {
      calls++;
      sentPhones.push(phone);
      if (typeof options.outcome === "function") return options.outcome(phone, calls);
      return options.outcome ?? { status: "accepted", message: "ok", receipt: `r-${calls}` };
    })
  } as unknown as ApprovalSmsService;

  const progress = {
    listActiveOverdueCandidates: jest.fn(async () => options.approvalCandidates ?? [])
  } as unknown as ApprovalProgressService;

  const independent = {
    listActiveOverdueCandidates: jest.fn(async () => options.independentCandidates ?? [])
  } as unknown as IndependentApprovalProgressService;

  const service = new OverdueDutySmsService(
    prisma as unknown as PrismaService,
    sms,
    progress,
    independent
  );

  return { service, auditLogs, sentPhones, sms, progress, independent };
}

describe("OverdueDutySmsService（超期自动催办短信）", () => {
  const originalEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  it("纯时间与阶梯解析正确（北京时间 09:30 与 24/72/144 小时三档）", () => {
    expect(parseOverdueThresholdsHours(undefined)).toEqual([24, 72, 144]);
    expect(parseOverdueThresholdsHours("48, 24, 96, 24")).toEqual([24, 48, 96]);
    expect(parseOverdueSendWindow(undefined)).toEqual({ hour: 9, minute: 30 });
    expect(parseOverdueSendWindow("10:15")).toEqual({ hour: 10, minute: 15 });

    // 2026-12-07 09:29 Shanghai = 01:29 UTC
    expect(isAtOrAfterSendWindow(shanghaiClock(new Date("2026-12-07T01:29:00.000Z")), { hour: 9, minute: 30 })).toBe(false);
    // 2026-12-07 09:30 Shanghai = 01:30 UTC
    expect(isAtOrAfterSendWindow(shanghaiClock(new Date("2026-12-07T01:30:00.000Z")), { hour: 9, minute: 30 })).toBe(true);

    expect(highestReachedOverdueTier(23.9 * 3_600_000, [24, 72, 144])).toBe(0);
    expect(highestReachedOverdueTier(24 * 3_600_000, [24, 72, 144])).toBe(1);
    expect(highestReachedOverdueTier(72 * 3_600_000, [24, 72, 144])).toBe(2);
    expect(highestReachedOverdueTier(144 * 3_600_000, [24, 72, 144])).toBe(3);
    expect(highestReachedOverdueTier(500 * 3_600_000, [24, 72, 144])).toBe(3);
  });

  it("09:30 前跳过；09:30 起（含周六日）按人每天合并发送 1 条，同日重复扫描绝不重发", async () => {
    // 2026-12-05 是周六
    const enteredAt = new Date("2026-12-03T00:00:00.000Z"); // 已超过 24h
    const harness = createHarness({
      approvalCandidates: [
        { dutyKey: "approval:r1:node:0", enteredAt, recipientIds: ["u-1", "u-2"] },
        { dutyKey: "approval:r2:node:0", enteredAt, recipientIds: ["u-1"] }
      ],
      independentCandidates: [
        { dutyKey: "independent:contract_economic_review:e1:node:0", enteredAt, recipientIds: ["u-1", "u-inactive"] }
      ]
    });

    // 周六 09:29 -> 不发
    const before = await harness.service.runDueSweep(new Date("2026-12-05T01:29:00.000Z"));
    expect(before.skipped).toBe(true);
    expect(harness.sentPhones).toEqual([]);

    // 周六 09:30 -> u-1 名下 3 条超期单合并为 1 条短信，u-2 发 1 条，停用账号跳过
    const atWindow = await harness.service.runDueSweep(new Date("2026-12-05T01:30:00.000Z"));
    expect(atWindow.skipped).toBe(false);
    expect(atWindow.sentCount).toBe(2);
    expect(harness.sentPhones).toEqual(["13800000001", "13800000002"]);

    // 同日 10:00 再次扫描 -> 幂等不重发
    const replay = await harness.service.runDueSweep(new Date("2026-12-05T02:00:00.000Z"));
    expect(replay.sentCount).toBe(0);
    expect(harness.sentPhones).toHaveLength(2);
  });

  it("严格遵守 24h / 72h / 144h 三档阶梯并在第 3 次后永久封顶", async () => {
    const enteredAt = new Date("2026-12-01T01:00:00.000Z"); // 北京时间 12-01 09:00
    const harness = createHarness({
      approvalCandidates: [{ dutyKey: "approval:r1:node:0", enteredAt, recipientIds: ["u-1"] }]
    });

    // 第 1 天 09:30（已满 24.5h）-> 第 1 次催办
    expect((await harness.service.runDueSweep(new Date("2026-12-02T01:30:00.000Z"))).sentCount).toBe(1);
    // 第 2 天 09:30（48.5h，未满 72h）-> 不催
    expect((await harness.service.runDueSweep(new Date("2026-12-03T01:30:00.000Z"))).sentCount).toBe(0);
    // 第 3 天 09:30（72.5h，满 72h）-> 第 2 次催办
    expect((await harness.service.runDueSweep(new Date("2026-12-04T01:30:00.000Z"))).sentCount).toBe(1);
    // 第 4、5 天 -> 不催
    expect((await harness.service.runDueSweep(new Date("2026-12-05T01:30:00.000Z"))).sentCount).toBe(0);
    expect((await harness.service.runDueSweep(new Date("2026-12-06T01:30:00.000Z"))).sentCount).toBe(0);
    // 第 6 天 09:30（144.5h，满 144h）-> 第 3 次催办（封顶）
    expect((await harness.service.runDueSweep(new Date("2026-12-07T01:30:00.000Z"))).sentCount).toBe(1);
    // 第 7 天、第 10 天 -> 已封顶不再发送
    expect((await harness.service.runDueSweep(new Date("2026-12-08T01:30:00.000Z"))).sentCount).toBe(0);
    expect((await harness.service.runDueSweep(new Date("2026-12-11T01:30:00.000Z"))).sentCount).toBe(0);

    expect(harness.sentPhones).toEqual(["13800000001", "13800000001", "13800000001"]);
    const consumedTiers = harness.auditLogs.filter(row => row.businessType === OVERDUE_TIER_CONSUMED_KIND);
    expect(consumedTiers).toHaveLength(3);
  });

  it("明确失败不消费档位（次日可重发）；结果待确认(unknown)视同已消费绝不自动重发", async () => {
    const enteredAt = new Date("2026-12-01T01:00:00.000Z");
    const harness = createHarness({
      approvalCandidates: [{ dutyKey: "approval:r1:node:0", enteredAt, recipientIds: ["u-1"] }],
      outcome: (_phone, callIndex) =>
        callIndex === 1
          ? { status: "failed", message: "provider rejected" }
          : { status: "unknown", message: "timeout" }
    });

    // 第 1 天发送明确失败 -> 当天不重发，且不消费档位
    const day1 = await harness.service.runDueSweep(new Date("2026-12-02T01:30:00.000Z"));
    expect(day1.sentCount).toBe(0);
    expect(day1.recipientOutcomes).toEqual([{ recipientId: "u-1", status: "failed", dutyCount: 1 }]);
    expect(harness.auditLogs.filter(row => row.businessType === OVERDUE_TIER_CONSUMED_KIND)).toHaveLength(0);
    expect(harness.auditLogs.filter(row => row.businessType === OVERDUE_DAILY_DIGEST_KIND)).toHaveLength(2);

    // 次日 09:30 窗口再次尝试 -> 变为 unknown，消费第 1 档，后续不再对第 1 档重发
    const day2 = await harness.service.runDueSweep(new Date("2026-12-03T01:30:00.000Z"));
    expect(day2.sentCount).toBe(1);
    expect(day2.recipientOutcomes).toEqual([{ recipientId: "u-1", status: "unknown", dutyCount: 1 }]);
    expect(harness.auditLogs.filter(row => row.businessType === OVERDUE_TIER_CONSUMED_KIND)).toHaveLength(1);
  });

  it("可通过 APPROVAL_SMS_OVERDUE_ENABLED=false 独立关闭超期自动催办", async () => {
    process.env.APPROVAL_SMS_OVERDUE_ENABLED = "false";
    const harness = createHarness({
      approvalCandidates: [{ dutyKey: "approval:r1:node:0", enteredAt: new Date("2026-12-01T00:00:00.000Z"), recipientIds: ["u-1"] }]
    });
    const res = await harness.service.runDueSweep(new Date("2026-12-05T01:30:00.000Z"));
    expect(res.skipped).toBe(true);
    expect(harness.sentPhones).toHaveLength(0);
  });

  it("BACKGROUND_WORKERS_ENABLED=false 不启动任何定时扫描；生产模式使用 15m 窗口调度而非 60s setInterval", async () => {
    jest.useFakeTimers();
    const setIntervalSpy = jest.spyOn(global, "setInterval");
    try {
      process.env.NODE_ENV = "production";
      delete process.env.SKIP_DATABASE_CONNECT;
      process.env.BACKGROUND_WORKERS_ENABLED = "false";

      const disabledHarness = createHarness({});
      const disabledSweep = jest.spyOn(disabledHarness.service, "runDueSweep");
      disabledHarness.service.onModuleInit();
      await jest.advanceTimersByTimeAsync(OVERDUE_SWEEP_BASE_INTERVAL_MS * 2);
      expect(disabledSweep).not.toHaveBeenCalled();
      expect(setIntervalSpy).not.toHaveBeenCalled();

      // 北京时间 09:00 距离 09:30 还剩 30 分钟
      expect(
        msUntilNextOverdueSendWindow(new Date("2026-12-07T01:00:00.000Z"), { hour: 9, minute: 30 })
      ).toBe(30 * 60_000);

      // 默认开启工作日汇总模式时，OverdueDutySmsService 不独立启动后台循环（由 DutyDigestSmsService 09:30 合流）
      delete process.env.BACKGROUND_WORKERS_ENABLED;
      delete process.env.APPROVAL_SMS_DIGEST_ENABLED;
      const mergedHarness = createHarness({});
      const mergedSweep = jest.spyOn(mergedHarness.service, "runDueSweep");
      mergedHarness.service.onModuleInit();
      await jest.advanceTimersByTimeAsync(20_000);
      expect(mergedSweep).not.toHaveBeenCalled();

      // 显式关闭汇总模式（APPROVAL_SMS_DIGEST_ENABLED=false）时，回退启动 15m 窗口调度而非 60s setInterval
      process.env.APPROVAL_SMS_DIGEST_ENABLED = "false";
      const enabledHarness = createHarness({});
      const enabledSweep = jest.spyOn(enabledHarness.service, "runDueSweep").mockResolvedValue({
        skipped: false,
        date: "2026-12-07",
        sentCount: 0,
        recipientOutcomes: []
      });
      enabledHarness.service.onModuleInit();
      expect(setIntervalSpy).not.toHaveBeenCalled();

      // 经过启动抖动后仅执行 1 次；再过 60 秒不会像旧版每分钟扫库！
      await jest.advanceTimersByTimeAsync(20_000);
      expect(enabledSweep).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(enabledSweep).toHaveBeenCalledTimes(1);

      enabledHarness.service.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(OVERDUE_SWEEP_BASE_INTERVAL_MS * 3);
      expect(enabledSweep).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
      setIntervalSpy.mockRestore();
    }
  });

  it("OPERATIONAL_WRITE_FREEZE_MODE=all 时立即停用并跳过超期扫描与候选收集，保持 sentCount=0 且零查库零发短信", async () => {
    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "all";
    delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;

    const harness = createHarness({
      approvalCandidates: [
        { dutyKey: "approval:r-frozen:node:0", enteredAt: new Date("2026-12-03T00:00:00.000Z"), recipientIds: ["u-1"] }
      ]
    });

    expect(harness.service.enabled()).toBe(false);
    const collected = await harness.service.collectUnconsumedOverdueByRecipient(
      new Date("2026-12-05T01:30:00.000Z")
    );
    expect(collected.size).toBe(0);

    const sweep = await harness.service.runDueSweep(new Date("2026-12-05T01:30:00.000Z"));
    expect(sweep).toEqual({
      skipped: true,
      date: "2026-12-05",
      sentCount: 0,
      recipientOutcomes: []
    });
    expect(harness.progress.listActiveOverdueCandidates).not.toHaveBeenCalled();
    expect(harness.independent.listActiveOverdueCandidates).not.toHaveBeenCalled();
    expect(harness.sentPhones).toHaveLength(0);
    expect(harness.auditLogs).toHaveLength(0);
  });

  it("deduplicates SignedContractSettlement between independent progress and manual scan and strictly respects project.isActive", async () => {
    const enteredAt = new Date("2026-12-01T00:00:00.000Z");
    const activeProjectId = "proj-active";
    const inactiveProjectId = "proj-inactive";
    const projects: Record<string, { isActive: boolean }> = {
      [activeProjectId]: { isActive: true },
      [inactiveProjectId]: { isActive: false }
    };
    const prisma: Record<string, unknown> = {
      $executeRaw: jest.fn(async () => 0),
      $queryRaw: jest.fn(async () => [
        { projectId: activeProjectId, userId: "u-1", roleKey: "contract_director", userIsActive: true }
      ]),
      $transaction: jest.fn(async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(prisma)),
      auditLog: {
        findMany: jest.fn(async () => []),
        findFirst: jest.fn(async () => null),
        createMany: jest.fn(async () => ({ count: 1 }))
      },
      user: {
        findUnique: jest.fn(async () => ({ isActive: true, phone: "13800000001" }))
      },
      project: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => projects[where.id] ?? null)
      },
      signedContractSettlement: {
        findMany: jest.fn(async () => [
          { id: "scs-active", projectId: activeProjectId, revision: 2, submittedAt: enteredAt },
          { id: "scs-inactive", projectId: inactiveProjectId, revision: 1, submittedAt: enteredAt }
        ])
      }
    };
    const sms = {
      available: jest.fn(() => true),
      sendOverdue: jest.fn(async () => ({ status: "accepted" as const, message: "ok" }))
    } as unknown as ApprovalSmsService;
    const progress = {
      listActiveOverdueCandidates: jest.fn(async () => [])
    } as unknown as ApprovalProgressService;
    const independent = {
      listActiveOverdueCandidates: jest.fn(async () => [
        // Duplicate candidate that independent progress would otherwise emit for the same signed settlement
        {
          dutyKey: "independent:signed_contract_settlement:scs-active:node:0",
          enteredAt,
          recipientIds: ["u-1"]
        },
        {
          dutyKey: "independent:signed_contract_settlement:scs-inactive:node:0",
          enteredAt,
          recipientIds: ["u-1"]
        },
        // Non-settlement independent candidate must be preserved
        {
          dutyKey: "independent:contract_economic_review:er-1:node:0",
          enteredAt,
          recipientIds: ["u-1"]
        }
      ])
    } as unknown as IndependentApprovalProgressService;

    const service = new OverdueDutySmsService(
      prisma as unknown as PrismaService,
      sms,
      progress,
      independent
    );

    const byRecipient = await service.collectUnconsumedOverdueByRecipient(
      new Date("2026-12-03T01:30:00.000Z")
    );
    const duties = byRecipient.get("u-1") ?? [];
    expect(duties.map(d => d.dutyKey).sort()).toEqual([
      "independent:contract_economic_review:er-1:node:0",
      "signed_settlement:scs-active:rev:2"
    ]);
  });
});
